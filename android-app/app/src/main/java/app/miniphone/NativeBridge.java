package app.miniphone;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 給網頁介面用的原生功能：
 * 1. request：由手機直接發 HTTP 請求（不受瀏覽器跨網域限制，可連本機或區網的後端）。
 * 2. requestStream：串流版本，邊收邊把文字丟回網頁（流式輸出用），可用 cancel 中途停止。
 * 3. getSecret / setSecret：API 金鑰用 Android Keystore 的 AES-GCM 加密後才存。
 * 4. saveFile：讓使用者選位置存檔（匯出預設用）。
 */
public class NativeBridge {
    private static final String KEY_ALIAS = "miniphone_secrets";
    private static final String PREFS = "secrets";

    private final WebView webView;
    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> live = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();

    NativeBridge(MainActivity ctx, WebView webView) {
        this.activity = ctx;
        this.webView = webView;
        this.prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public boolean isNative() {
        return true;
    }

    /** spec: {method, url, headers:{}, body:string|null, timeoutMs} → 回呼 window.__nativeResp(id, status, text, error) */
    @JavascriptInterface
    public void request(final String id, final String specJson) {
        pool.execute(() -> run(id, specJson, false));
    }

    /** 串流：每收到一段就呼叫 window.__nativeChunk(id, text)，結束時呼叫 window.__nativeResp(id, status, errorBody, error) */
    @JavascriptInterface
    public void requestStream(final String id, final String specJson) {
        pool.execute(() -> run(id, specJson, true));
    }

    @JavascriptInterface
    public void cancel(String id) {
        cancelled.put(id, true);
        HttpURLConnection c = live.get(id);
        if (c != null) pool.execute(c::disconnect);
    }

    private void run(String id, String specJson, boolean stream) {
        int status = 0;
        String text = "";
        String error = "";
        HttpURLConnection conn = null;
        try {
            JSONObject spec = new JSONObject(specJson);
            String method = spec.optString("method", "GET");
            int timeout = spec.optInt("timeoutMs", 120000);
            conn = (HttpURLConnection) new URL(spec.getString("url")).openConnection();
            live.put(id, conn);
            conn.setRequestMethod(method);
            conn.setConnectTimeout(Math.min(timeout, 20000));
            conn.setReadTimeout(timeout);
            JSONObject headers = spec.optJSONObject("headers");
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    conn.setRequestProperty(k, headers.getString(k));
                }
            }
            if (spec.has("body") && !spec.isNull("body")) {
                byte[] data = spec.getString("body").getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(data);
                }
            }
            status = conn.getResponseCode();
            if (status >= 400) {
                InputStream es = conn.getErrorStream();
                text = es == null ? "" : readAll(es);
            } else if (stream) {
                Reader r = new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8);
                char[] buf = new char[4096];
                int n;
                while ((n = r.read(buf)) > 0) {
                    final String js = "window.__nativeChunk(" + JSONObject.quote(id) + "," + JSONObject.quote(new String(buf, 0, n)) + ")";
                    webView.post(() -> webView.evaluateJavascript(js, null));
                }
                r.close();
            } else {
                text = readAll(conn.getInputStream());
            }
        } catch (Exception e) {
            error = cancelled.containsKey(id) ? "cancelled" : e.getClass().getSimpleName() + ": " + e.getMessage();
        } finally {
            live.remove(id);
            cancelled.remove(id);
            if (conn != null) conn.disconnect();
        }
        final String js = "window.__nativeResp(" + JSONObject.quote(id) + "," + status + ","
                + JSONObject.quote(text) + "," + JSONObject.quote(error) + ")";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    /** 跳出系統的「另存新檔」，結果呼叫 window.__nativeSaved(ok) */
    @JavascriptInterface
    public void saveFile(final String fileName, final String content) {
        activity.runOnUiThread(() -> activity.saveFile(fileName, content));
    }

    void notifySaved(boolean ok) {
        webView.post(() -> webView.evaluateJavascript("window.__nativeSaved && window.__nativeSaved(" + ok + ")", null));
    }

    @JavascriptInterface
    public String getSecret(String name) {
        String stored = prefs.getString(name, null);
        if (stored == null) return "";
        try {
            byte[] all = Base64.decode(stored, Base64.NO_WRAP);
            byte[] iv = new byte[12];
            System.arraycopy(all, 0, iv, 0, 12);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            byte[] plain = c.doFinal(all, 12, all.length - 12);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean setSecret(String name, String value) {
        try {
            if (value == null || value.isEmpty()) {
                prefs.edit().remove(name).apply();
                return true;
            }
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = c.getIV();
            byte[] enc = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] all = new byte[iv.length + enc.length];
            System.arraycopy(iv, 0, all, 0, iv.length);
            System.arraycopy(enc, 0, all, iv.length, enc.length);
            prefs.edit().putString(name, Base64.encodeToString(all, Base64.NO_WRAP)).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    private static String readAll(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        return bos.toString("UTF-8");
    }
}
