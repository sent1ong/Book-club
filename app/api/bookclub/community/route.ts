import { NextRequest } from "next/server";
import webpush from "web-push";
import { admin, ApiError, authorize, fail, rateLimit, readBody } from "../../../security/server";
import { isRegisteredGroup } from "../../../security/groups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    "mailto:bookclub@example.com",
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: unknown) => typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
const text = (value: unknown, max: number): value is string => typeof value === "string" && !!value.trim() && Array.from(value.trim()).length <= max;
const messages = ["이용할 수 없는 모임입니다.", "모임 운영 연도를 확인해 주세요.", "이 모임의 리뷰를 선택해 주세요.",
  "이 모임의 모임원을 선택해 주세요.", "이의 제기는 1~300자로 입력해 주세요.", "모임원을 선택해 주세요.",
  "같은 제출 번호로 다른 이의 제기를 저장할 수 없습니다.", "이 모임의 공동책장 등록 기간이 아닙니다.",
  "해당 연도에 본인이 등록한 완독 리뷰를 선택해 주세요.", "모임원과 선정 이유(1~200자)를 확인해 주세요.",
  "같은 제출 번호로 다른 선정을 저장할 수 없습니다.", "다른 화면에서 선정이 변경되었습니다. 다시 불러온 뒤 저장해 주세요.",
  "증언은 1~300자로 입력해 주세요.", "이미 증언이 등록된 이의 제기입니다.", "심리 종결 후에는 증인을 소환할 수 없어요.", "이의 제기와 리뷰 작성자를 제외한 모임원을 선택해 주세요.",
  "비밀번호는 숫자 4자리로 입력해 주세요.", "최종 변론은 1~300자로 입력해 주세요.", "원본 리뷰 작성자 이름을 선택해 주세요.", "이미 최종 변론이 등록된 이의 제기입니다.", "이의 제기를 찾을 수 없어요. 다시 불러와 주세요."];
const password = (value: unknown): value is string => typeof value === "string" && /^[0-9]{4}$/.test(value);

async function notifyAction(
  db: ReturnType<typeof admin>,
  params: {
    group: string;
    bookId: string;
    objectionId: string;
    kind: "witness" | "defense";
    sender: string;
    content: string;
    submissionId: string;
  },
) {
  const { group, bookId, objectionId, kind, sender, content, submissionId } = params;
  const preview = Array.from(content.trim()).slice(0, 120).join("");

  // 책 정보 및 이의 제기 정보 조회
  const [{ data: book }, { data: obj }] = await Promise.all([
    db.from("books").select("title, user_name").eq("group_name", group).eq("id", bookId).maybeSingle(),
    db.from("objections").select("user_name, witness").eq("group_name", group).eq("id", objectionId).maybeSingle(),
  ]);

  const bookTitle = book?.title || "리뷰";
  const recipientSet = new Set<string>();
  if (book?.user_name) recipientSet.add(book.user_name);
  if (obj?.user_name) recipientSet.add(obj.user_name);
  const witnessName = (obj?.witness as { user_name?: string } | null)?.user_name;
  if (witnessName) recipientSet.add(witnessName);
  recipientSet.delete(sender);

  // 1) 우편함 알림(mailbox_notifications) 저장
  const recipients = Array.from(recipientSet);
  if (recipients.length > 0) {
    const mailRows = recipients.map((recipient) => ({
      group_name: group,
      recipient,
      kind,
      book_id: bookId,
      source_id: submissionId,
      sender,
      book_title: bookTitle,
      preview,
      created_at: new Date().toISOString(),
    }));
    try {
      await db.from("mailbox_notifications").insert(mailRows);
    } catch {
      // 알림 저장 실패가 본 요청을 막지 않도록 무시
    }
  }

  // 2) 웹 푸시 알림 발송
  if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    const pushTitle =
      kind === "witness"
        ? `📜 ${sender}님의 증언 등록`
        : `🗣️ ${sender}님의 최종 변론`;
    const pushBody = `「${bookTitle}」: ${preview}`;

    let query = db
      .from("push_subscriptions")
      .select("endpoint, p256dh, auth, user_name")
      .eq("group_name", group);

    if (sender) {
      query = query.or(`user_name.is.null,user_name.neq.${sender}`);
    }

    const { data: subs } = await query;
    const payload = JSON.stringify({
      title: pushTitle,
      body: pushBody,
      url: `/?group=${encodeURIComponent(group)}`,
    });

    const expiredEndpoints: string[] = [];
    await Promise.allSettled(
      (subs || []).map(async (sub) => {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload,
          );
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            expiredEndpoints.push(sub.endpoint);
          }
        }
      }),
    );

    if (expiredEndpoints.length > 0) {
      await db
        .from("push_subscriptions")
        .delete()
        .eq("group_name", group)
        .in("endpoint", expiredEndpoints);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await readBody(request);
    if (typeof body.group !== "string" || !isRegisteredGroup(body.group)) throw new ApiError("등록되지 않은 모임입니다.", 404);
    const [room] = await Promise.all([authorize(request, body.group), rateLimit(request, body.group, "community", 120)]);
    const group = room.group_name;
    const db = admin();
    let result;
    if (body.action === "pet-care-stats") {
      if (!id(body.generation)) throw new ApiError("이 모임의 펫을 선택해 주세요.");
      result = await db.rpc("bc_pet_care_stats", { p_group: group, p_generation_id: body.generation });
    } else if (body.action === "defenses-read") {
      if (!id(body.book)) throw new ApiError("이 모임의 리뷰를 선택해 주세요.");
      result = await db.rpc("bc_defenses_read", { p_group: group, p_book_id: body.book });
    } else if (body.action === "witnesses-create") {
      if (!id(body.book) || !id(body.id) || !text(body.member, 120) || !text(body.content, 300) || typeof body.submission !== "string" || !uuid.test(body.submission)) throw new ApiError("증언은 1~300자로 입력해 주세요.");
      await rateLimit(request, group, "witnesses-create", 20);
      result = await db.rpc("bc_witnesses_create", { p_group: group, p_book_id: body.book, p_objection_id: body.id, p_user_name: body.member, p_content: body.content.trim(), p_submission_id: body.submission });
    } else if (body.action === "defenses-create") {
      if (!id(body.book) || !id(body.id) || !text(body.member, 120) || !text(body.content, 300) || typeof body.submission !== "string" || !uuid.test(body.submission)) throw new ApiError("최종 변론은 1~300자로 입력해 주세요.");
      await rateLimit(request, group, "defenses-create", 20);
      result = await db.rpc("bc_defenses_create", { p_group: group, p_book_id: body.book, p_objection_id: body.id, p_user_name: body.member, p_content: body.content.trim(), p_submission_id: body.submission });
    } else if (body.action === "objections-read") {
      if (!(body.book === undefined || id(body.book)) || !Number.isSafeInteger(body.offset) || body.offset < 0) throw new ApiError("조회 범위를 확인해 주세요.");
      result = await db.rpc("bc_objections_read", { p_group: group, p_book_id: body.book ?? null, p_offset: body.offset, p_limit: 100 });
    } else if (body.action === "objections-create") {
      if (!id(body.book) || !text(body.member, 120) || !text(body.content, 300) || typeof body.submission !== "string" || !uuid.test(body.submission)) throw new ApiError("모임원과 이의 제기(1~300자)를 확인해 주세요.");
      if (!password(body.password)) throw new ApiError("비밀번호는 숫자 4자리로 입력해 주세요.");
      await rateLimit(request, group, "objections-create", 20);
      result = await db.rpc("bc_objections_create", { p_group: group, p_book_id: body.book, p_user_name: body.member, p_content: body.content.trim(), p_submission_id: body.submission, p_password: body.password });
    } else if (body.action === "objections-change") {
      if (!id(body.book) || !id(body.id) || !["edit", "delete"].includes(body.change) || (body.change === "edit" && !text(body.content, 300))) throw new ApiError("수정·삭제할 이의 제기와 내용을 확인해 주세요.");
      if (!password(body.password)) throw new ApiError("비밀번호는 숫자 4자리로 입력해 주세요.");
      await rateLimit(request, group, "objections-change", 20);
      result = await db.rpc("bc_objections_change", { p_group: group, p_book_id: body.book, p_id: body.id, p_password: body.password, p_action: body.change, p_content: body.change === "edit" ? body.content.trim() : null });
    } else if (body.action === "shelf-read") {
      if (!(body.member === undefined || text(body.member, 120)) || !Number.isSafeInteger(body.offset) || body.offset < 0 ||
        !(body.year === undefined || (Number.isSafeInteger(body.year) && body.year >= 2020 && body.year <= 2100)))
        throw new ApiError("조회 범위를 확인해 주세요.");
      result = await db.rpc("bc_shared_shelf_read", {
        p_group: group,
        p_user_name: body.member ?? null,
        p_offset: body.offset,
        p_limit: 200,
        p_year: body.year ?? null,
      });
    } else if (body.action === "shelf-save") {
      if (!id(body.book) || !text(body.member, 120) || !text(body.reason, 200) || typeof body.submission !== "string" || !uuid.test(body.submission) || !(body.version === null || id(body.version))) throw new ApiError("선정 도서와 이유(1~200자)를 확인해 주세요.");
      await rateLimit(request, group, "shelf-save", 20);
      result = await db.rpc("bc_shared_shelf_save", { p_group: group, p_user_name: body.member, p_book_id: body.book, p_reason: body.reason.trim(), p_submission_id: body.submission, p_expected_version: body.version });
    } else throw new ApiError("잘못된 요청입니다.");
    if (result.error) throw new ApiError(messages.includes(result.error.message) ? result.error.message : "처리하지 못했어요. 다시 불러온 뒤 시도해 주세요.", 400);
    if (body.action === "objections-change" && result.data?.ok !== true) {
      const errors: Record<string, string> = { password: "비밀번호가 일치하지 않습니다.", rate_limit: "시도 횟수를 초과했어요. 15분 후 다시 시도해 주세요.", legacy: "이전 기록은 비밀번호가 없어 수정·삭제할 수 없어요.", not_found: "이의 제기를 찾을 수 없어요. 다시 불러와 주세요.", invalid: "비밀번호와 수정 내용을 확인해 주세요." };
      throw new ApiError(errors[result.data?.reason] || "처리하지 못했어요. 다시 시도해 주세요.", result.data?.reason === "rate_limit" ? 429 : 400);
    }

    // 증언 / 최종 변론 저장 성공 시 우편함 알림 + 웹 푸시 발송
    if (body.action === "witnesses-create" || body.action === "defenses-create") {
      await notifyAction(db, {
        group,
        bookId: body.book,
        objectionId: body.id,
        kind: body.action === "witnesses-create" ? "witness" : "defense",
        sender: body.member,
        content: body.content.trim(),
        submissionId: body.submission,
      }).catch(() => {});
    }

    return Response.json({ data: result.data, error: null }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
