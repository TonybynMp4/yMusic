# Local library

Folders are scanned into SQLite (`library/scan.rs`). A song's id is a hash of its path, so retagging a file updates its row, and moving it makes a new one. A file whose modification time has not changed since the last scan is not read again.

A scan drops the songs whose files are gone, but not when it only failed to look. Songs under a subfolder it cannot read are kept. So are all of a folder's songs when the folder is missing or completely empty, which is what a drive that isn't mounted looks like, and the scan summary names that folder. The cost is that deleting every file in a folder leaves its songs listed until the folder is removed from the library.

Scans and folder removals run on a blocking thread, one at a time.

Adding a folder opens the native picker from Rust: `library_add_folder` takes no path, so the webview can ask for a picker but cannot name a directory to scan. The webview has no dialog permission of its own.

## Cover art

A song's art is the first picture embedded in its tags (an ID3 `APIC` frame, a FLAC `PICTURE` block and so on), copied into the art cache once per song because the webview's asset protocol only reaches that directory. A song without one has no art. It never borrows a cover image from its folder.

A folder's sidebar row and page use the folder's own cover image: a file at its top level named `cover`, `folder`, `front` or `album` (in that order of preference, any case) with a `jpg`, `jpeg`, `png` or `webp` extension. Images in subfolders belong to their albums and are ignored. The app asks for every folder's cover after each scan, through `library_folder_cover`, which copies the image into the cache under a name that includes a hash of its bytes, so a replaced image gets a new URL the webview has not cached. It removes the old copy when the image is replaced or gone, and only answers for folders the user added.

A scan skips files whose modification time hasn't changed, unless the song's cached cover is missing from the disk. Rebuild in [Settings](settings.md#cache) (`library_rebuild_art`) is a scan that also reads every song with a cover again and writes the cover over the old one. Nothing is deleted first, so covers of a folder that isn't mounted survive it. Every scan of the whole library, and removing a folder, ends by deleting the covers no song or folder uses any more.

On its page, a folder with no cover image uses the art of the album most of its songs are from (songs with no album tag count by their art), so one stray single does not stand for it. Its sidebar row keeps the folder icon. Under the title the page shows the song count, the total length and the folder's path.
