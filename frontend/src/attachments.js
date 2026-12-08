// Files attached to a message, however they arrive: chosen with the paperclip,
// dropped on a chat, or pasted from the clipboard (a screenshot, a copied image).
// WhatsApp shows these types as a photo or a video; anything else goes as a document.
export const formats = {image: ["image/jpeg","image/png","image/webp","image/gif"], video: ["video/mp4"], document: ["application/pdf","text/plain","application/octet-stream"]};

export const fileKind = file => formats.image.includes(file.type) ? "image" : formats.video.includes(file.type) ? "video" : "document";

// The files of a drop or a paste (a DataTransfer). Folders and empty entries are left out.
export function transferFiles(transfer) {
  if (!transfer) return [];
  const files = transfer.files?.length ? Array.from(transfer.files)
    : Array.from(transfer.items || []).filter(item => item.kind === "file").map(item => item.getAsFile());
  return files.filter(file => file && file.size > 0);
}

// True while something being dragged over the page holds files (not text or a link).
export const carriesFiles = event => Array.from(event.dataTransfer?.types || []).includes("Files");

// A pasted screenshot arrives as "image.png" every time: give it a name that tells them apart.
export function namedFile(file) {
  if (file.name && file.name !== "image.png") return file;
  const stamp = new Date().toISOString().slice(0,19).replace(/[T:]/g,"-");
  const extension = (file.type.split("/")[1] || "png").replace("jpeg","jpg");
  try { return new File([file], "pasted-" + stamp + "." + extension, {type:file.type,lastModified:Date.now()}); }
  catch { return file; }
}

export function readBase64(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("Could not read the attachment. Please select it again."));
    reader.readAsDataURL(file);
  });
}
