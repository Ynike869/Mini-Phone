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
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 給網頁介面用的原生功能：
 * 1. request：由手機直接發 HTTP 請求（不受瀏覽器跨網域限制，可連本機或區網的後端）。
 * 2. getSecret / setSecret：API 金鑰用 Android Keystore 的 AES-GCM 加密後才存。
 */
public class NativeBridge {
    private static final String KEY_ALIAS = "miniphone_secrets";
    private static final String PREFS = "secrets";

    private final WebView webView;
    private final SharedPreferences prefs;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    NativeBridge(Context ctx, WebView webView) {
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
        pool.execute(() -> {
            int status = 0;
            String text = "";
            String error = "";
            HttpURLConnection conn = null;
            try {
                JSONObject spec = new JSONObject(specJson);
                String method = spec.optString("method", "GET");
                int timeout = spec.optInt("timeoutMs", 120000);
                conn = (HttpURLConnection) new URL(spec.getString("url")).openConnection();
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
                InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                text = is == null ? "" : readAll(is);
            } catch (Exception e) {
                error = e.getClass().getSimpleName() + ": " + e.getMessage();
            } finally {
                if (conn != null) conn.disconnect();
            }
            final String js = "window.__nativeResp(" + JSONObject.quote(id) + "," + status + ","
                    + JSONObject.quote(text) + "," + JSONObject.quote(error) + ")";
            webView.post(() -> webView.evaluateJavascript(js, null));
        });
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
