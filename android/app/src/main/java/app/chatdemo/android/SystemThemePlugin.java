package app.chatdemo.android;

import android.content.res.Configuration;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 把 Android 的 uiMode 暴露给 Web 层。
 *
 * Activity 声明了 uiMode configChanges，系统切换深浅色时不会重建，WebView 的
 * prefers-color-scheme 可能保持旧值；MainActivity 在 onConfigurationChanged 中
 * 通过本插件推送 themeChange，让页面无需重启即可跟随系统。
 */
@CapacitorPlugin(name = "SystemTheme")
public class SystemThemePlugin extends Plugin {
    private static SystemThemePlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    @PluginMethod
    public void getTheme(PluginCall call) {
        JSObject result = new JSObject();
        result.put("dark", isDarkMode());
        call.resolve(result);
    }

    /** 当前系统是否处于深色模式 */
    private boolean isDarkMode() {
        int uiMode = getContext().getResources().getConfiguration().uiMode;
        return (uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** 供 MainActivity 在系统深浅色切换时调用；没有 Web 监听者时静默忽略。 */
    public static void notifyThemeChanged(boolean dark) {
        SystemThemePlugin plugin = instance;
        if (plugin == null) {
            return;
        }
        try {
            JSObject result = new JSObject();
            result.put("dark", dark);
            plugin.notifyListeners("themeChange", result);
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) {
            instance = null;
        }
        super.handleOnDestroy();
    }
}
