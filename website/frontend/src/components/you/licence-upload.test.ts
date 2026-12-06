import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import {
  checkLicenceFile,
  uploadLicenceImage,
  UploadError,
} from "./licence-upload";

vi.mock("@/config", () => ({ useMocks: false }));

const file = (type: string, bytes = 10) =>
  new File([new Uint8Array(bytes)], "front.jpg", { type });

describe("checkLicenceFile", () => {
  it("accepts JPEG, PNG and WebP up to 5 MB", () => {
    for (const t of ["image/jpeg", "image/png", "image/webp"])
      expect(checkLicenceFile(file(t))).toBeNull();
    expect(checkLicenceFile(file("image/png", 5 * 1024 * 1024))).toBeNull();
  });
  it("refuses other types, empty and oversize files", () => {
    expect(checkLicenceFile(file("application/pdf"))).toMatch(
      /JPEG, PNG or WebP/,
    );
    expect(checkLicenceFile(file("image/jpeg", 0))).toMatch(/empty/);
    expect(checkLicenceFile(file("image/jpeg", 5 * 1024 * 1024 + 1))).toMatch(
      /5 MB/,
    );
  });
});

describe("uploadLicenceImage", () => {
  const presigned = {
    url: "https://storage.example.test/yb-uploads",
    fields: { key: "licences/u/abc.jpg", policy: "p", "x-amz-signature": "s" },
    key: "licences/u/abc.jpg",
    expires_in: 300,
  };
  beforeEach(() => {
    vi.spyOn(api, "presignUpload").mockResolvedValue(presigned);
  });
  afterEach(() => vi.restoreAllMocks());

  it("posts every field then the file last, to the storage URL, without cookies", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const key = await uploadLicenceImage(file("image/jpeg"));
    expect(api.presignUpload).toHaveBeenCalledWith({
      kind: "licence",
      content_type: "image/jpeg",
    });
    expect(key).toBe(presigned.key);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(presigned.url);
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("omit");
    const names = [...(init?.body as FormData).keys()];
    expect(names).toEqual(["key", "policy", "x-amz-signature", "file"]);
  });

  it("throws UploadError when storage refuses or is unreachable", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(uploadLicenceImage(file("image/png"))).rejects.toBeInstanceOf(
      UploadError,
    );
    fetchSpy.mockRejectedValueOnce(new TypeError("network"));
    await expect(uploadLicenceImage(file("image/png"))).rejects.toBeInstanceOf(
      UploadError,
    );
  });
});
