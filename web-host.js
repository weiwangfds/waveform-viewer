// Web page host for the NSH app. File handles stay in the browser page; the
// app only receives metadata and asks the page to upload byte ranges directly
// from the browser `File` object, so huge captures are never loaded into the
// NSH runtime or JS memory.

export function createHost(player) {
  void player;
  const files = new Map();
  let nextId = 1;

  const pickFiles = () =>
    new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".csv,.tsv,.txt,.isf,.wfm,.trc,.000,.bin,.hdr,.wvf,.h5,.hdf5";
      input.multiple = true;
      input.style.display = "none";
      let answered = false;
      const finish = (list) => {
        if (answered) return;
        answered = true;
        input.remove();
        const picked = [];
        for (const file of list) {
          const id = `file-${nextId++}`;
          files.set(id, file);
          picked.push({
            id,
            name: file.name,
            size: file.size,
            lastModified: file.lastModified,
            type: file.type,
          });
        }
        resolve(picked);
      };
      input.addEventListener("change", () => finish([...(input.files ?? [])]));
      input.addEventListener("cancel", () => finish([]));
      document.body.append(input);
      input.click();
    });

  const uploadChunk = async (args) => {
    const { fileId, url, start, end } = args ?? {};
    const file = files.get(fileId);
    if (!file) {
      throw new Error("selected file is no longer available; select it again to resume upload");
    }
    const response = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: file.slice(start, end),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(text || `HTTP ${response.status}`);
    }
    return text ? JSON.parse(text) : {};
  };

  const releaseFile = (args) => {
    const fileId = args?.fileId;
    if (typeof fileId === "string") files.delete(fileId);
    return true;
  };

  const downloadFile = (args) => {
    const { name, data, mime } = args ?? {};
    let blob;
    if (typeof data === "string") {
      blob = new Blob([data], { type: mime || "text/plain;charset=utf-8" });
    } else if (Array.isArray(data)) {
      blob = new Blob([new Uint8Array(data)], { type: mime || "application/octet-stream" });
    } else {
      throw new Error("unsupported download payload");
    }
    return saveBlob(blob, name);
  };

  const saveBlob = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = String(name || "export");
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  };

  // IndexedDB serializes read/write transactions across tabs, including
  // plain HTTP deployments where the Web Locks API may be unavailable.
  let database;
  const openNotes = () => {
    if (!database) {
      database = new Promise((resolve, reject) => {
        const request = indexedDB.open("waveform-viewer-edits", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("edits");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    return database;
  };

  const localEdit = async ({ scope, key, initial, expected, value, action }) => {
    const db = await openNotes();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("edits", "readwrite");
      const store = tx.objectStore("edits");
      const id = [scope, key];
      const request = store.get(id);
      let result;
      request.onsuccess = () => {
        // A null tombstone prevents migration from resurrecting deleted edits.
        const missing = request.result === undefined;
        const current = missing ? initial ?? null : request.result;
        if (action === "load") {
          if (missing && current !== null) store.put(current, id);
          result = { ok: true, value: current };
        } else if (action === "save" && (current === expected || current === value)) {
          store.put(value, id);
          result = { ok: true, value };
        } else {
          result = { ok: false, value: current };
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error("Browser storage unavailable"));
    });
  };

  const downloadArchive = async ({ names, name }) => {
    // A relative address stays beside the page, so subpath deployments post
    // to `<mount>/api/exports/zip` on the same origin.
    const endpoint = "api/exports/zip";
    let handle;
    if (window.showSaveFilePicker && navigator.userActivation?.isActive) {
      try {
        handle = await window.showSaveFilePicker({ suggestedName: name });
      } catch (error) {
        if (error.name === "AbortError") return false;
        if (error.name !== "SecurityError") throw error;
      }
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(names),
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/zip")) {
      const detail = await response.json().catch(() => null);
      throw new Error(detail?.error || `HTTP ${response.status}`);
    }
    if (handle) await response.body.pipeTo(await handle.createWritable());
    else saveBlob(await response.blob(), name);
    return true;
  };

  return {
    async call(name, args) {
      switch (name) {
        case "waveform.pickFiles":
          return await pickFiles();
        case "waveform.uploadChunk":
          return await uploadChunk(args);
        case "waveform.releaseFile":
          return releaseFile(args);
        case "waveform.localEdit":
          return await localEdit(args);
        case "waveform.downloadArchive":
          return await downloadArchive(args);
        case "waveform.download":
          return downloadFile(args);
        default:
          throw new Error(`no host function ${name}`);
      }
    },
  };
}
