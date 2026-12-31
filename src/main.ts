/*! *************************************************
    Copyright (c) 2020 lideming

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
************************************************* */

// file: main.ts
// TypeScript is required.

// Why do we need React and Vue.js? ;)
// Update: We have webfx now.

import { Toast, ToastsContainer } from "./Infra/viewlib";
import { ui } from "./Infra/UI";
import { playerCore } from "./Player/PlayerCore";
import { api } from "./API/Api";
import { user } from "./API/User";
import { listIndex } from "./Track/ListIndex";
import { uploads } from "./Track/Uploads";
import { discussion, notes } from "./Comments/Discussion";
import { router } from "./Infra/Router";
import { settingsUI } from "./Settings/SettingsUI";
import { msgcli } from "./API/MessageClient";
import { nowPlaying } from "./Track/NowPlaying";
import { listenTogether } from "./Player/ListenTogether";
import { ListenTogetherDialog } from "./Player/ListenTogetherDialog";
import { crossDevice } from "./Player/CrossDevice";
import { CrossDeviceDialog } from "./Player/CrossDeviceDialog";
import * as Lyrics from "./Lyrics/Lyrics";
import { LyricsView } from "./Lyrics/LyricsView";
import { LineView } from "./Lyrics/LineView";
import { lyricsEdit } from "./Lyrics/LyricsEdit";
import { settings } from "./Settings/Settings";
import { playerFX } from "./Player/PlayerFX";
import { userStore, UserStoreFields, UserStoreItem } from "./API/UserStore";
import { plugins } from "./Plugins/plugins";

import * as webfx from "@yuuza/webfx";

// Both browser entry points publish this API as window.mcloud.
export {
  api,
  crossDevice,
  CrossDeviceDialog,
  discussion,
  listenTogether,
  ListenTogetherDialog,
  listIndex,
  Lyrics,
  LyricsView,
  LineView,
  lyricsEdit,
  msgcli,
  notes,
  nowPlaying,
  playerCore,
  playerFX,
  plugins,
  router,
  settings,
  settingsUI,
  Toast,
  ToastsContainer,
  ui,
  uploads,
  user,
  userStore,
  UserStoreItem,
  UserStoreFields,
  webfx,
};
export * from './Track/Track';
export * from './Track/TrackContextMenu';
