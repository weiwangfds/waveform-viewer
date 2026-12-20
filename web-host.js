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
      input.accept = ".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values";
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

  return {
    async call(name, args) {
      switch (name) {
        case "waveform.pickFiles":
          return await pickFiles();
        case "waveform.uploadChunk":
          return await uploadChunk(args);
        case "waveform.releaseFile":
          return releaseFile(args);
        case "waveform.download":
          return downloadFile(args);
        default:
          throw new Error(`no host function ${name}`);
      }
    },
  };
}
