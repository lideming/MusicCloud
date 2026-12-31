// The regular webfx entry, including the user's DOM/Canvas renderer choice.
export * from "./main";
import { injectCss } from "./Infra/viewlib";
import { history } from "./Track/History";
import { search } from "./Track/Search";
import { comments } from "./Comments/Discussion";
import { initListenTogetherUI } from "./Player/ListenTogetherDialog";
import { initCrossDeviceUI } from "./Player/CrossDeviceDialog";
import { appVersion } from "./Settings/AppVersion";
import { serviceWorkerClient } from "./ServiceWorker/client";
import { infoProvider } from "./Overlay/infoProvider";
import {
  settings,
  playerCore,
  ui,
  playerFX,
  user,
  uploads,
  discussion,
  notes,
  nowPlaying,
  listenTogether,
  crossDevice,
  listIndex,
  msgcli,
  router,
  plugins,
  webfx,
} from "./main";

import style from "../style.less";

function init() {
  console.time("[Main] app init()");
  settings.init();
  checkMode();
  injectStyle();
  playerCore.init();
  ui.init();
  playerFX.init();
  user.init();
  uploads.init();
  search.init();
  history.init();
  discussion.init();
  notes.init();
  nowPlaying.init();
  listenTogether.init();
  initListenTogetherUI();
  crossDevice.init();
  initCrossDeviceUI();
  comments.init();
  listIndex.init();
  msgcli.init();
  router.init();
  appVersion.showUpdatedToast();
  serviceWorkerClient.init();
  plugins.init();
  infoProvider.init(playerCore);
  console.timeEnd("[Main] app init()");

  waitInitialLoading();
}

async function waitInitialLoading() {
  try {
    ui.preload.jsok();
    ui.preload.progress(0.33);
    const stateText = ui.preload.log("Logging in...", "info");
    await Promise.race([
      webfx.sleepAsync(1000),
      user
        .waitLogin(false)
        .then(() => {
          stateText.text = "Loading plugins...";
          ui.preload.progress(0.66);
        })
        .then(() => plugins.waitPluginsLoading())
        .then(() => {
          stateText.text = "";
          ui.preload.progress(1);
        }),
    ]);
  } finally {
    ui.preload.end();
  }
}

function checkMode() {
  if (localStorage.getItem("mcloud-dev") == "1") {
    webfx.startBlockingDetect();
  }
}

function injectStyle() {
  webfx.injectWebfxCss();
  injectCss(style, { tag: "style#mcloud-injected-style" });
}

init();
