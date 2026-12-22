package app.chatdemo.android;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.util.Base64;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import androidx.core.content.FileProvider;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Collections;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "PrivateDevice")
public class PrivateDevicePlugin extends Plugin {
    private static final String ALIAS = "chat-demo.credential.v1";
    private static final String LEGACY_ALIAS = "private.deepseek.credential.v1";
    private static final String SEALED_KEY = "sealed-v2";
    private static final String LEGACY_SEALED_KEY = "sealed";
    private static final String STORE = "AndroidKeyStore";
    private static final int IV_SIZE = 12;
    /** Web 层图片预览浮层是否打开；MainActivity 返回键据此只关闭预览 */
    private static volatile boolean imagePreviewOpen;
    private OutputStream output;
    private boolean choosing;
    private File preview;
    private String previewType;

    /** 只供本机应用主页面向用户刚选定的 ZIP 目标写入，不接受路径或 URI。 */
    @Override
    public void load() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return;
        WebViewCompat.addWebMessageListener(getBridge().getWebView(), "ChatDemoExport",
            Collections.singleton("https://localhost"), (view, message, origin, mainFrame, reply) -> {
                if (!mainFrame || message.getType() != WebMessageCompat.TYPE_ARRAY_BUFFER) return;
                byte[] bytes = message.getArrayBuffer();
                getBridge().execute(() -> {
                    boolean ok = writeArchiveBlock(bytes);
                    view.post(() -> reply.postMessage(ok ? "ok" : "error"));
                });
            });
    }

    private synchronized boolean writeArchiveBlock(byte[] bytes) {
        if (output == null || preview != null || bytes.length > 1024 * 1024) return false;
        try {
            output.write(bytes);
            return true;
        } catch (IOException error) {
            return false;
        }
    }

    @PluginMethod
    public void setImagePreviewOpen(PluginCall call) {
        imagePreviewOpen = call.getBoolean("open", false);
        call.resolve();
    }

    /**
     * 让系统栏/窗口底色跟随页面皮肤：Capacitor SystemBars 会把 DecorView 底色重置成
     * 主题的 windowBackground（深色主题下是 #151517），和黑金皮肤页面背景不一致，
     * 顶部状态栏就会出现一条灰色。这里用页面实际背景色覆盖窗口、状态栏、导航栏和 WebView 底色。
     */
    @PluginMethod
    public void setBackgroundColor(PluginCall call) {
        String color = call.getString("color", "");
        int parsed;
        try {
            parsed = Color.parseColor(color);
        } catch (Exception error) {
            call.resolve();
            return;
        }
        final int value = parsed;
        getActivity().runOnUiThread(() -> {
            try {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null) {
                    webView.setBackgroundColor(value);
                }
                android.view.Window window = getActivity().getWindow();
                window.setBackgroundDrawable(new ColorDrawable(value));
                window.getDecorView().setBackgroundColor(value);
                // Android 14 及以下状态栏/导航栏仍是独立窗口，需要显式着色；
                // Android 15+ 强制 edge-to-edge 时这两行会被系统忽略，由 DecorView 底色兜底。
                window.setStatusBarColor(value);
                window.setNavigationBarColor(value);
            } catch (Exception ignored) {
            }
        });
        call.resolve();
    }

    public static boolean isImagePreviewOpen() {
        return imagePreviewOpen;
    }

    public static void resetImagePreviewOpen() {
        imagePreviewOpen = false;
    }

    private SharedPreferences vault() {
        return getContext().getSharedPreferences("credential", Context.MODE_PRIVATE);
    }

    private SecretKey key(String alias, boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        if (!store.containsAlias(alias) && create) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
            generator.init(new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
            return generator.generateKey();
        }
        return (SecretKey) store.getKey(alias, null);
    }

    @PluginMethod
    public void readKey(PluginCall call) {
        try {
            JSObject result = new JSObject();
            SharedPreferences preferences = vault();
            String stored = preferences.getString(SEALED_KEY, null);
            String alias = ALIAS;
            if (stored == null) {
                stored = preferences.getString(LEGACY_SEALED_KEY, null);
                alias = LEGACY_ALIAS;
            }
            if (stored != null) {
                byte[] packed = Base64.decode(stored, Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(alias, false), new GCMParameterSpec(128, packed, 0, IV_SIZE));
                byte[] plaintext = cipher.doFinal(packed, IV_SIZE, packed.length - IV_SIZE);
                result.put("value", new String(plaintext, StandardCharsets.UTF_8));
                Arrays.fill(plaintext, (byte) 0);
            }
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Secure storage could not be read");
        }
    }

    @PluginMethod
    public void writeKey(PluginCall call) {
        try {
            String value = call.getString("value");
            if (value == null) throw new IllegalArgumentException();
            SharedPreferences.Editor editor = vault().edit().remove(LEGACY_SEALED_KEY);
            if (value.isEmpty()) {
                editor.remove(SEALED_KEY);
            } else {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key(ALIAS, true));
                byte[] iv = cipher.getIV();
                if (iv.length != IV_SIZE) throw new IllegalStateException();
                byte[] payload = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                byte[] packed = Arrays.copyOf(iv, IV_SIZE + payload.length);
                System.arraycopy(payload, 0, packed, IV_SIZE, payload.length);
                editor.putString(SEALED_KEY, Base64.encodeToString(packed, Base64.NO_WRAP));
            }
            if (!editor.commit()) throw new IOException();
            call.resolve();
        } catch (Exception e) {
            call.reject("Secure storage could not be updated");
        }
    }

    @PluginMethod
    public synchronized void createDocument(PluginCall call) {
        if (choosing || output != null) {
            call.reject("Another export is active");
            return;
        }
        choosing = true;
        try {
            String mime = call.getString("mime", "application/octet-stream");
            if (call.getBoolean("preview", false)) {
                Intent viewer = new Intent(Intent.ACTION_VIEW).setDataAndType(
                    android.net.Uri.parse("content://" + getContext().getPackageName() + ".fileprovider/preview"), mime);
                if (viewer.resolveActivity(getContext().getPackageManager()) != null) {
                    File directory = new File(getContext().getCacheDir(), "previews");
                    if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
                    File[] oldFiles = directory.listFiles();
                    if (oldFiles != null) {
                        for (File old : oldFiles) old.delete();
                    }
                    preview = File.createTempFile("attachment-", ".preview", directory);
                    output = new FileOutputStream(preview);
                    previewType = mime;
                    choosing = false;
                    JSObject response = new JSObject();
                    response.put("opened", true);
                    call.resolve(response);
                    return;
                }
            }
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(call.getString("mime", "application/zip"))
                .putExtra(Intent.EXTRA_TITLE, call.getString("name", "history.zip"));
            startActivityForResult(call, intent, "documentChosen");
        } catch (Exception e) {
            preview = null;
            choosing = false;
            call.reject("File picker unavailable");
        }
    }

    @ActivityCallback
    private synchronized void documentChosen(PluginCall call, ActivityResult result) {
        choosing = false;
        if (call == null) return;
        JSObject response = new JSObject();
        try {
            boolean ok = result.getResultCode() == Activity.RESULT_OK;
            if (ok) {
                output = getContext().getContentResolver().openOutputStream(result.getData().getData(), "wt");
                if (output == null) throw new IOException();
            }
            response.put("opened", ok);
            call.resolve(response);
        } catch (Exception e) {
            call.reject("Could not open the destination");
        }
    }

    @PluginMethod
    public synchronized void writeChunk(PluginCall call) {
        try {
            if (output == null) throw new IOException();
            output.write(Base64.decode(call.getString("data", ""), Base64.NO_WRAP));
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not write the file");
        }
    }

    @PluginMethod
    public synchronized void closeDocument(PluginCall call) {
        try {
            if (output != null) output.close();
            if (preview != null && call.getBoolean("complete", false)) {
                android.net.Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", preview);
                Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, previewType)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(view);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not finish the file");
        } finally {
            output = null;
            preview = null;
        }
    }

    @Override
    protected synchronized void handleOnDestroy() {
        try {
            if (output != null) output.close();
        } catch (IOException ignored) {
        } finally {
            output = null;
            preview = null;
        }
        super.handleOnDestroy();
    }
}
