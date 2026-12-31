// Loaded instead of the regular entry when the experimental UI is selected.
export * from "../main";
import {
  crossDevice,
  listenTogether,
  msgcli,
  playerCore,
  playerFX,
  plugins,
  router,
  settings,
  ui,
  user,
  webfx,
} from "../main";
import { infoProvider } from "../Overlay/infoProvider";
import { serviceWorkerClient } from "../ServiceWorker/client";
import { onRhythmSettingChanged, rhythmEnabled } from "../Player/Rhythm";
import { lang } from "./Locale";
import { start } from "./App";
import style from "./shell.less";

function mountShell() {
  document
    .getElementById("meta-theme-color")!
    .setAttribute("content", "#fcfaf6");
  const styles = document.createElement("style");
  styles.textContent = style;
  document.head.appendChild(styles);
  const canvas = document.createElement("canvas");
  canvas.id = "music";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "MusicCloud");
  document.body.prepend(canvas);
  const splash = document.getElementById("preload-overlay")!;
  splash.removeAttribute("lang");
  splash.querySelector("h1")!.insertAdjacentHTML(
    "afterbegin",
    `
    <svg width="42" height="42" viewBox="0 0 36 36" aria-hidden="true">
      <path d="M8 13v10M13 9v18M18 6v24M23 11v14M28 14v8" stroke="white" stroke-width="3" stroke-linecap="round"/>
    </svg>`,
  );
  const status = ui.preload.domInfos!;
  status.textContent = "";
  status.style.removeProperty("min-height");
  status.setAttribute("role", "status");
  status.insertAdjacentHTML(
    "afterend",
    `
    <div id="preload-actions">
      <button id="preload-manual" hidden></button>
      <button id="preload-settings" hidden></button>
    </div>`,
  );
}

function setupRhythm() {
  let activating: AbortController | undefined;
  const activate = () => {
    if (playerFX.webAudioInited) {
      playerFX.resumeWebAudio();
      return;
    }
    if (
      activating ||
      !rhythmEnabled() ||
      playerFX.isNativeAudioBypass ||
      typeof AudioContext === "undefined" ||
      !(navigator as any).userActivation?.isActive
    )
      return;
    activating = new AbortController();
    void playerFX
      .prepareMusicAudio(activating.signal)
      .catch((error) => {
        console.warn("[PlayerFX] rhythm WebAudio unavailable", error);
      })
      .finally(() => {
        activating = undefined;
      });
  };
  playerCore.onPlayGesture = activate;
  onRhythmSettingChanged((enabled) => {
    if (!enabled) activating?.abort();
    else if (playerCore.isPlaying) activate();
  });
}

settings.init();
ui.lang.curLang = lang();
webfx.injectWebfxCss();
mountShell();
playerCore.init();
playerFX.init();
setupRhythm();
ui.windowTitle.init();
ui.notification.init();
document.addEventListener("visibilitychange", () => {
  ui.isVisible.value = !document.hidden;
});
listenTogether.init();
crossDevice.init();
msgcli.init();
// The sign-in form can stay open indefinitely, or auto-login can be cancelled.
// Load the account's plugins only after a successful sign-in.
user.onSwitchedUser.add((info) => {
  if (info) plugins.init();
});
start();
router.init();
infoProvider.init(playerCore);
serviceWorkerClient.init();
