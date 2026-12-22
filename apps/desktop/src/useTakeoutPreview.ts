import { useEffect, useRef, useState } from "react";
import {
  historyDiscardTakeoutPreview,
  historyImportTakeout,
  type ImportPreview,
} from "@ymusic/ipc";

function discard(token: string) {
  historyDiscardTakeoutPreview(token).catch((err: unknown) =>
    console.warn("could not discard the Takeout preview", err),
  );
}

/**
 * The Takeout file last chosen. Rust keeps all its plays in memory under the
 * preview's token, so leaving the page drops one that was not imported.
 */
export function useTakeoutPreview() {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  /** The token to drop on leaving. Null while an import is using it. */
  const unused = useRef<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (unused.current !== null) discard(unused.current);
      unused.current = null;
    };
  }, []);

  /** Shows a file once it is read, unless the page was left in the meantime. */
  const show = (picked: ImportPreview) => {
    if (!mounted.current) {
      discard(picked.token);
      return;
    }
    unused.current = picked.token;
    setPreview(picked);
  };

  const cancel = () => {
    if (unused.current !== null) discard(unused.current);
    unused.current = null;
    setPreview(null);
  };

  /** Imports the plays. After a failure the same preview can be tried again. */
  const commit = async (token: string) => {
    unused.current = null;
    try {
      await historyImportTakeout(token);
    } catch (err) {
      if (mounted.current) unused.current = token;
      else discard(token);
      throw err;
    }
    setPreview(null);
  };

  return { preview, show, cancel, commit };
}
