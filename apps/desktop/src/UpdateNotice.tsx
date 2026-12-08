import { openUrl } from "@tauri-apps/plugin-opener";

import { Banner, BannerAction, BannerClose, BannerTitle } from "@/components/ui/banner";
import type { UpdatesState } from "./useUpdates.ts";

/**
 * A newer release, until dismissed. A `.deb` install updates from here;
 * anything else links to the release.
 */
export function UpdateNotice({ updates }: { updates: UpdatesState }) {
  const { update, dismissed, installing, installError } = updates;
  if (update === null || dismissed) return null;
  return (
    <Banner onClose={updates.dismiss} className="fixed right-4 bottom-28 z-50 max-w-md">
      <BannerTitle>
        {installError ?? `yMusic ${update.version} is available`}
        {update.install === "no-pkexec" && (
          <span className="block text-muted-foreground">
            Install it from the release page. Updating from here needs pkexec.
          </span>
        )}
      </BannerTitle>
      {update.install === "in-app" ? (
        <BannerAction disabled={installing} onClick={() => void updates.install()}>
          {installing ? "Updating…" : installError ? "Try again" : "Update and restart"}
        </BannerAction>
      ) : (
        <BannerAction onClick={() => void openUrl(update.url)}>Get it</BannerAction>
      )}
      {!installing && <BannerClose />}
    </Banner>
  );
}
