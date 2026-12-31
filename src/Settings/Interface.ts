import { playerCore } from "../Player/PlayerCore";

/** Switch entries on the next document, independently of the webfx renderer. */
export function setMotmotMode(enabled: boolean) {
  if (enabled) localStorage.setItem("mcloud-motmot", "1");
  else localStorage.removeItem("mcloud-motmot");
  // Settings is a dialog in webfx; let its usual landing route take over.
  if (!enabled && location.hash === "#settings")
    history.replaceState(null, "", location.pathname + location.search);
  // This explicit restart should not display the player's leave-page warning.
  playerCore.pause();
  location.reload();
}
