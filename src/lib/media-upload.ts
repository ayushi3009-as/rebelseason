"use client";

import { uploadToCloudinary, type UploadFolder } from "@/lib/cloudinary-upload";

// Browser side of admin uploads. Asks our server for a short-lived signed link and sends the file
// straight to the R2 bucket. When the server says MEDIA_PROVIDER is "cloudinary" (rollback), the old
// Cloudinary upload is used instead, so every admin screen keeps calling just this one function.

const FOLDER_NAMES: Record<UploadFolder, string> = {
  "rebel-season/products": "products",
  "rebel-season/categories": "categories",
  "rebel-season/storefront": "storefront",
};

function putFile(uploadUrl: string, file: File, headers: Record<string, string>, onProgress?: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(Object.assign(new Error("Network error during upload"), { network: true }));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.send(file);
  });
}

/** Uploads an image (or, for the storefront, a video) and returns the address to store in the database. */
export async function uploadMedia(file: File, folder: UploadFolder, onProgress?: (percent: number) => void): Promise<string> {
  const res = await fetch("/api/admin/media/upload-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName: file.name, contentType: file.type, size: file.size, folder: FOLDER_NAMES[folder] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Could not authorise upload");

  if (data.provider === "cloudinary") return uploadToCloudinary(file, folder);

  // One automatic retry on a network error; the signed link stays valid for 10 minutes.
  try {
    await putFile(data.uploadUrl, file, data.headers, onProgress);
  } catch (error) {
    if (!(error as { network?: boolean }).network) throw error;
    await putFile(data.uploadUrl, file, data.headers, onProgress);
  }
  return data.publicUrl as string;
}
