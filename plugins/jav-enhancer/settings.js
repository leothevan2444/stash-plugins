(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.JavEnhancer.registerSettings = factory;
})(globalThis, function registerSettings(context) {
  "use strict";
  const { api, h, tabCodeEnabled } = context;
  if (typeof api.hooks?.useSettings !== "function" || typeof api.libraries?.Intl?.useIntl !== "function") return;

  function Settings({ fallback }) {
    const { plugins, savePluginSettings } = api.hooks.useSettings();
    const intl = api.libraries.Intl.useIntl();
    const BooleanSetting = api.components.BooleanSetting;
    if (!BooleanSetting) return fallback;
    const settings = plugins?.["jav-enhancer"] || {};
    const zh = intl.locale.startsWith("zh");
    return h("div", { className: "plugin-settings" }, h(BooleanSetting, {
      id: "plugin-jav-enhancer-show_code_in_tab",
      heading: zh ? "标签页显示番号" : "Show code in browser tabs",
      subHeading: zh ? "在影片详情页的浏览器标签中显示工作室代码。" : "Show the studio code in browser-tabs on scene detail pages.",
      checked: tabCodeEnabled(settings),
      onChange: value => savePluginSettings("jav-enhancer", { ...settings, show_code_in_tab: value }),
    }));
  }

  // Use the native setting row and save lifecycle, with an explicit default and
  // localized copy instead of the manifest renderer's false-for-unset boolean.
  api.patch.after("PluginSettings", (props, ...rest) => {
    const original = rest[rest.length - 1];
    return props.pluginID === "jav-enhancer" ? h(Settings, { fallback: original }) : original;
  });
});
