import { useState } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/**
 * Share where the system has no share sheet (Linux): the link, to copy. Open
 * while `url` is set.
 *
 * YouTube Music's web dialog also has buttons for sites, but the apps people
 * paste music links into, such as Discord and Instagram, have no share URL to
 * open, so they would all end at Copy anyway.
 */
export function ShareDialog({
  url,
  onClose,
  onError,
}: {
  url: string | null;
  onClose: () => void;
  onError: (error: unknown) => void;
}) {
  return (
    <Dialog open={url !== null} onOpenChange={(open) => open || onClose()}>
      <DialogContent className="max-w-md">
        {/* Mounted afresh on each opening, so "Copied" does not carry over. */}
        {url !== null && <ShareBody url={url} onError={onError} />}
      </DialogContent>
    </Dialog>
  );
}

function ShareBody({ url, onError }: { url: string; onError: (error: unknown) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Share</DialogTitle>
      </DialogHeader>
      <div className="flex gap-2">
        <Input
          readOnly
          aria-label="Link"
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true), onError)}
        >
          {copied ? <IconCheck /> : <IconCopy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </>
  );
}
