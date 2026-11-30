import { NextRequest } from "next/server";
import { admin, ApiError, authorize, fail, rateLimit } from "../../../security/server";
import { isRegisteredGroup } from "../../../security/groups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUCKET = "book-photos";
const MAX_BYTES = 4 * 1024 * 1024; // 4MB 상한 (클라이언트 압축 후 보통 100~300KB)

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const group = formData.get("group");
    if (typeof group !== "string" || !isRegisteredGroup(group)) {
      throw new ApiError("등록되지 않은 모임입니다.", 404);
    }

    const [found] = await Promise.all([
      authorize(request, group),
      rateLimit(request, group, "photo-upload", 40),
    ]);
    const verifiedGroup = found.group_name;
    const db = admin();

    const action = formData.get("action");

    // 1. 기존 이미지 파일 삭제 요청
    const safeFolder = Buffer.from(verifiedGroup, "utf8").toString("hex");
    if (action === "delete") {
      const imageUrl = formData.get("imageUrl");
      if (typeof imageUrl === "string" && imageUrl.includes("/storage/v1/object/public/book-photos/")) {
        const path = imageUrl.split("/storage/v1/object/public/book-photos/")[1]?.split("?")[0];
        if (path && (path.startsWith(`${safeFolder}/`) || path.startsWith(`${verifiedGroup}/`))) {
          await admin().storage.from("book-photos").remove([decodeURIComponent(path)]);
        }
      }
      return Response.json({ data: true, error: null });
    }

    // 2. 새 이미지 업로드 요청
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("첨부할 사진 파일을 선택해 주세요.");
    }
    if (!file.type.startsWith("image/")) {
      throw new ApiError("이미지 파일만 첨부할 수 있습니다.");
    }
    if (file.size > MAX_BYTES) {
      throw new ApiError("사진 용량이 너무 큽니다. (최대 4MB)");
    }

    const ext =
      file.type === "image/png"
        ? "png"
        : file.type === "image/webp"
          ? "webp"
          : file.type === "image/heic"
            ? "heic"
            : file.type === "image/heif"
              ? "heif"
              : "jpg";
    const filePath = `${safeFolder}/${Date.now()}_${crypto.randomUUID()}.${ext}`;
    const arrayBuffer = await file.arrayBuffer();

    const { error: uploadError } = await db.storage
      .from(BUCKET)
      .upload(filePath, Buffer.from(arrayBuffer), {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) {
      throw new ApiError("사진 업로드에 실패했습니다. 잠시 후 다시 시도해 주세요.", 503);
    }

    const { data: publicData } = db.storage.from(BUCKET).getPublicUrl(filePath);
    return Response.json({ data: { url: publicData.publicUrl }, error: null });
  } catch (error) {
    return fail(error);
  }
}
