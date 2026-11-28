package app.chatdemo.android;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** 与 Web 深色主题的 --dsw-static-neutral-bluish-950（rgb(21, 21, 23)）保持一致 */
    private static final int DARK_BACKGROUND = 0xFF151517;
    private static final int LIGHT_BACKGROUND = 0xFFFFFFFF;

    /**
     * Android 13+ 的预测性返回回调；Android 16 目标 SDK 36 默认走这条通道而不是 onBackPressed。
     * 用 Object 保存，避免 Android 12 及以下在加载类时解析不存在的 API 33 类型。
     */
    private Object backCallback;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PrivateDevicePlugin.class);
        registerPlugin(SystemThemePlugin.class);
        registerPlugin(CityLocationPlugin.class);
        super.onCreate(savedInstanceState);
        // 进程重建时清空预览状态，避免返回键误以为还停留在图片预览
        PrivateDevicePlugin.resetImagePreviewOpen();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            OnBackInvokedCallback callback = this::handleBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                callback
            );
            backCallback = callback;
        }
        // 启动首帧就按当前系统深浅色设置 WebView 底色，避免深色模式下露出白底
        syncSystemTheme(isDarkMode(getResources().getConfiguration()));
    }

    @Override
    public void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            try {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(
                    (OnBackInvokedCallback) backCallback
                );
            } catch (Exception ignored) {
                // Activity 已销毁时忽略
            }
            backCallback = null;
        }
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        syncSystemTheme(isDarkMode(newConfig));
    }

    /** Android 12 及以下的兼容通道 */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    /**
     * 统一返回处理：
     * 1. 原生标记显示图片预览中，通知 Web 层关闭浮层，App 保持前台；
     * 2. 有 WebView 历史时回退；
     * 3. 兜底：再问一次 WebView DOM 是否有预览浮层（防止插件状态丢失或异步未到达），有则关闭；
     * 4. 都没有才结束 Activity（等价系统默认返回）。
     */
    private void handleBack() {
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
            finish();
            return;
        }
        if (PrivateDevicePlugin.isImagePreviewOpen()) {
            PrivateDevicePlugin.resetImagePreviewOpen();
            closeImagePreview(webView);
            return;
        }
        if (webView.canGoBack()) {
            webView.goBack();
            return;
        }
        webView.evaluateJavascript(
            "(function(){return document.querySelector('[data-ds-image-preview]')?'1':'0'})()",
            value -> {
                if (isFinishing()) {
                    return;
                }
                if (value != null && value.contains("1")) {
                    PrivateDevicePlugin.resetImagePreviewOpen();
                    closeImagePreview(webView);
                } else {
                    finish();
                }
            }
        );
    }

    private static void closeImagePreview(WebView webView) {
        webView.evaluateJavascript(
            "window.dispatchEvent(new Event('ds:close-image-preview'))",
            null
        );
    }

    private static boolean isDarkMode(Configuration configuration) {
        return (configuration.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** 同步 WebView 窗口底色，并通知 Web 层立刻切换主题（无需重启应用） */
    private void syncSystemTheme(boolean dark) {
        try {
            if (getBridge() != null) {
                WebView webView = getBridge().getWebView();
                if (webView != null) {
                    webView.setBackgroundColor(dark ? DARK_BACKGROUND : LIGHT_BACKGROUND);
                }
            }
        } catch (Exception ignored) {
        }
        SystemThemePlugin.notifyThemeChanged(dark);
    }
}
