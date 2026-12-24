import { NextRequest } from "next/server";
import {
  admin,
  ApiError,
  authorize,
  fail,
  rateLimit,
  readBody,
} from "../../security/server";
import { planQuery, positiveId, text } from "../../security/query-policy";
import { isRegisteredGroup } from "../../security/groups";
import { readCareTimes } from "../../pets/careTimes.server";
import {
  sendNewChatPush,
  sendNewCommentPush,
  sendNewDisputePush,
  sendNewReviewPush,
} from "../../security/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const ok = (data: unknown, count?: number | null) =>
  Response.json(
    { data, error: null, ...(typeof count === "number" ? { count } : {}) },
    { headers: { "Cache-Control": "no-store" } },
  );

// 입력 중 상태 메모리 저장소 (DB 수정 없이 가볍게 동작)
const typingState = new Map<string, Map<string, number>>();

async function rowInGroup(table: string, id: unknown, group: string) {
  if (!positiveId(id)) throw new ApiError("잘못된 번호입니다.");
  const result = await admin()
    .from(table)
    .select("id")
    .eq("id", id)
    .eq("group_name", group)
    .maybeSingle();
  if (result.error) throw new ApiError("대상을 확인하지 못했습니다.", 503);
  if (!result.data)
    throw new ApiError("이 모임의 대상을 찾을 수 없습니다.", 404);
}

export async function POST(request: NextRequest) {
  try {
    const body = await readBody(request);
    if (typeof body.group !== "string" || !isRegisteredGroup(body.group))
      throw new ApiError("등록되지 않은 모임입니다.", 404);
    // Both checks must finish before any application data is queried or changed.
    const [found] = await Promise.all([
      authorize(request, body.group),
      rateLimit(request, body.group, "requests", 240),
    ]);
    const group = found.group_name;
    const db = admin();

    if (body.kind === "care-times") {
      if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 2 ||
          body.ids.some(id => !positiveId(id)) || new Set(body.ids.map(String)).size !== body.ids.length)
        throw new ApiError("조회할 펫 번호를 확인해 주세요.");
      return ok(await readCareTimes(db, group, body.ids));
    }

    if (body.kind === "comment") {
      if (
        !["edit", "delete"].includes(body.action) ||
        !positiveId(body.id) ||
        typeof body.password !== "string" ||
        !/^\d{4}$/.test(body.password)
      )
        throw new ApiError("비밀번호는 숫자 4자리로 입력해 주세요.");
      if (body.action === "edit") text(body.content, 10000, true);
      await rateLimit(request, group, "comment-password", 15, 900);
      // An additional shared per-comment budget prevents guessing from rotating IPs.
      await rateLimit(request, group, "comment-" + body.id, 10, 900);
      const result = await db.rpc("bc_change_comment", {
        p_group: group,
        p_id: body.id,
        p_password: body.password,
        p_action: body.action,
        p_content: body.action === "edit" ? body.content : null,
      });
      if (result.error) throw new ApiError("댓글을 처리하지 못했습니다.", 503);
      if (!result.data)
        throw new ApiError(
          "비밀번호가 일치하지 않거나 댓글을 찾을 수 없습니다.",
          403,
        );
      return ok(true);
    }

    if (body.kind === "rpc") {
      await rateLimit(request, group, "pet", 60);
      const args = body.args;
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new ApiError("잘못된 요청입니다.");
      let parameters: Record<string, unknown>;
      if (["pet_check_lifecycle", "pet_adopt_egg"].includes(body.name)) {
        if (
          args.p_group_name !== group ||
          Object.keys(args).some((key) => key !== "p_group_name")
        )
          throw new ApiError("다른 모임에 접근할 수 없습니다.", 403);
        parameters = { p_group_name: group };
      } else if (body.name === "pet_do_care") {
        await rowInGroup("pet_generations", args.p_generation_id, group);
        text(args.p_user_name, 30, true);
        if (!["feed", "pet"].includes(args.p_action_type))
          throw new ApiError("잘못된 돌보기입니다.");
        parameters = {
          p_generation_id: args.p_generation_id,
          p_user_name: args.p_user_name,
          p_action_type: args.p_action_type,
        };
      } else if (body.name === "pet_name_baby") {
        await rowInGroup("pet_generations", args.p_generation_id, group);
        text(args.p_pet_name, 20, true);
        text(args.p_named_by, 30, true);
        parameters = {
          p_generation_id: args.p_generation_id,
          p_pet_name: args.p_pet_name,
          p_named_by: args.p_named_by,
        };
      } else throw new ApiError("허용되지 않은 기능입니다.", 403);
      const result = await db.rpc(body.name, parameters);
      if (result.error)
        throw new ApiError(
          body.name === "pet_do_care"
            ? "돌보기를 완료하지 못했습니다. 오늘 횟수와 펫 상태를 확인해 주세요."
            : "펫 상태를 확인한 뒤 다시 시도해 주세요.",
        );
      return ok(result.data);
    }

    if (body.kind === "plan-review") {
      if (!positiveId(body.plan_id) || typeof body.submission !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.submission))
        throw new ApiError("예고장 연결 정보를 확인해 주세요.");
      const validated = planQuery({ table: "books", action: "insert", rows: body.review }, group);
      if (validated.rows.length !== 1) throw new ApiError("리뷰는 하나씩 등록해 주세요.");
      const { group_name: ignored, ...review } = validated.rows[0];
      await rateLimit(request, group, "writes", 60);
      const result = await db.rpc("bc_create_review_from_plan", {
        p_group: group, p_plan_id: body.plan_id, p_submission_id: body.submission, p_review: review,
      });
      if (result.error) {
        const messages: Record<string, string> = {
          "Plan unavailable": "원본 예고장을 찾을 수 없습니다. 취소 후 예고 목록을 확인해 주세요.",
          "Review must match the selected plan": "제목·작가·장르·이름은 선택한 예고장과 일치해야 합니다.",
          "Submission content changed": "이전 제출 결과가 남아 있습니다. 처음 제출한 내용으로 다시 확인해 주세요. 중복 등록은 하지 않았습니다.",
        };
        throw new ApiError(messages[result.error.message] || "예고 이행 기록을 저장하지 못했습니다. 입력을 유지했으니 다시 시도해 주세요.");
      }
      await sendNewReviewPush(group, {
        title: review.title,
        author: review.author,
        userName: review.user_name,
      });
      return ok(result.data);
    }

    if (body.kind === "chat") {
      if (body.action === "typing") {
        const userName = typeof body.user_name === "string" ? body.user_name.trim().slice(0, 30) : "";
        if (!userName) return ok(false);
        let groupMap = typingState.get(group);
        if (!groupMap) {
          groupMap = new Map();
          typingState.set(group, groupMap);
        }
        if (body.is_typing) groupMap.set(userName, Date.now());
        else groupMap.delete(userName);
        return ok(true);
      }

      if (body.action === "notify") {
        const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
        const enabled = Boolean(body.enabled);
        if (!endpoint) return ok(false);
        const upd = await db
          .from("push_subscriptions")
          .update({ chat_enabled: enabled })
          .eq("group_name", group)
          .eq("endpoint", endpoint);
        if (upd.error) throw new ApiError("불판 알림 설정을 저장하지 못했습니다.", 503);
        return ok(true);
      }

      if (body.action === "read") {
        const beforeId = positiveId(body.before_id) ? Number(body.before_id) : null;
        const search = typeof body.q === "string" ? body.q.trim().slice(0, 100) : "";
        const author = typeof body.author === "string" ? body.author.trim().slice(0, 30) : "";

        let query = db
          .from("chat_messages")
          .select("id, user_name, content, reply_to_id, reply_to_user, reply_to_preview, is_spoiler, created_at")
          .eq("group_name", group)
          .order("id", { ascending: false })
          .limit(50);

        if (beforeId) query = query.lt("id", beforeId);
        if (author && author !== "전체") query = query.eq("user_name", author);
        if (search) query = query.ilike("content", `%${search}%`);

        const result = await query;
        if (result.error) throw new ApiError("불판 대화를 불러오지 못했습니다.", 503);
        const items = (result.data || []).reverse();

        const now = Date.now();
        const groupMap = typingState.get(group);
        const typingUsers: string[] = [];
        if (groupMap) {
          for (const [name, ts] of groupMap.entries()) {
            if (now - ts < 6000) typingUsers.push(name);
            else groupMap.delete(name);
          }
        }
        return ok({
          items,
          has_more: (result.data || []).length === 50,
          typing_users: typingUsers,
        });
      }

      if (body.action === "unread") {
        const afterId = positiveId(body.after_id) ? Number(body.after_id) : 0;
        const result = await db
          .from("chat_messages")
          .select("id")
          .eq("group_name", group)
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (result.error) throw new ApiError("불판 상태를 확인하지 못했습니다.", 503);
        const latestId = result.data?.id ?? 0;
        return ok({ latest_id: latestId, has_unread: latestId > afterId });
      }

      if (body.action === "create") {
        await rateLimit(request, group, "writes", 60);
        text(body.user_name, 30, true);
        text(body.content, 500, true);
        const userName = String(body.user_name).trim();
        const content = String(body.content).trim();
        const isSpoiler = Boolean(body.is_spoiler);
        const password = typeof body.password === "string" ? body.password : "";
        if (password && !/^\d{4}$/.test(password)) {
          throw new ApiError("비밀번호는 숫자 4자리로 입력해 주세요.");
        }

        let replyToId: number | null = null;
        let replyToUser: string | null = null;
        let replyToPreview: string | null = null;

        if (positiveId(body.reply_to_id)) {
          const target = await db
            .from("chat_messages")
            .select("id, user_name, content")
            .eq("group_name", group)
            .eq("id", body.reply_to_id)
            .maybeSingle();
          if (target.data) {
            replyToId = target.data.id;
            replyToUser = target.data.user_name;
            replyToPreview = String(target.data.content || "").slice(0, 40);
          }
        }

        const result = await db
          .from("chat_messages")
          .insert({
            group_name: group,
            user_name: userName,
            content,
            password_hash: password || null,
            reply_to_id: replyToId,
            reply_to_user: replyToUser,
            reply_to_preview: replyToPreview,
            is_spoiler: isSpoiler,
          })
          .select("id, user_name, content, reply_to_id, reply_to_user, reply_to_preview, is_spoiler, created_at")
          .single();

        if (result.error) {
          throw new ApiError(`메시지를 보내지 못했습니다. (${result.error.message})`, 503);
        }

        // 전송 즉시 입력 중 상태 해제
        typingState.get(group)?.delete(userName);

        await sendNewChatPush(group, {
          userName,
          content,
          isSpoiler,
        });

        return ok(result.data);
      }

      if (body.action === "delete") {
        if (!positiveId(body.id) || typeof body.password !== "string" || !/^\d{4}$/.test(body.password)) {
          throw new ApiError("비밀번호는 숫자 4자리로 입력해 주세요.");
        }
        await rateLimit(request, group, "chat-password", 15, 900);
        const target = await db
          .from("chat_messages")
          .select("id, password_hash")
          .eq("group_name", group)
          .eq("id", body.id)
          .maybeSingle();
        if (!target.data) throw new ApiError("메시지를 찾을 수 없습니다.", 404);
        if (!target.data.password_hash || target.data.password_hash !== body.password) {
          throw new ApiError("비밀번호가 일치하지 않습니다.", 403);
        }
        const del = await db.from("chat_messages").delete().eq("group_name", group).eq("id", body.id);
        if (del.error) throw new ApiError("메시지를 삭제하지 못했습니다.", 503);
        return ok(true);
      }

      throw new ApiError("허용되지 않은 불판 작업입니다.");
    }

    if (body.kind !== "query") throw new ApiError("허용되지 않은 작업입니다.");
    const plan = planQuery(body, group);
    if (plan.action !== "select") await rateLimit(request, group, "writes", 60);
    if (plan.table === "book_comments" && plan.action === "insert") {
      if (plan.rows.length !== 1)
        throw new ApiError("댓글은 하나씩 등록해 주세요.");
      const row = plan.rows[0];
      const result = await db.rpc("bc_create_comment", {
        p_group: group,
        p_book_id: row.book_id,
        p_user_name: row.user_name,
        p_password: row.password,
        p_content: row.content,
        p_parent_id: row.parent_comment_id ?? null,
      });
      if (result.error)
        throw new ApiError(
          "댓글을 저장하지 못했습니다. 모임과 답글 대상을 확인해 주세요.",
        );

      const bookInfo = await db
        .from("books")
        .select("title")
        .eq("group_name", group)
        .eq("id", row.book_id)
        .maybeSingle();

      await sendNewCommentPush(group, {
        bookTitle: bookInfo.data?.title,
        userName: row.user_name,
        content: row.content,
        isReply: Boolean(row.parent_comment_id),
      });
      return ok(null);
    }
    
    if (body.submission !== undefined) {
      if (plan.action !== "insert" || !["books", "reading_plans"].includes(plan.table) || plan.rows.length !== 1 || typeof body.submission !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.submission)) throw new ApiError("등록 요청 번호를 확인해 주세요.");
      const { group_name: ignored, ...payload } = plan.rows[0];
      const result = await db.rpc("bc_insert_record_once", { p_group: group, p_table: plan.table, p_submission_id: body.submission, p_payload: payload });
      if (result.error) throw new ApiError(result.error.message === "Submission content changed" ? "이전 제출 내용으로 결과를 확인해 주세요. 중복 등록하지 않았습니다." : result.error.message === "Submitted record deleted" ? "이미 저장한 뒤 삭제된 기록입니다. 목록을 확인해 주세요." : "등록을 완료하지 못했습니다. 입력 내용과 연결 상태를 확인해 주세요.");
      if (plan.table === "books") {
        await sendNewReviewPush(group, {
          title: payload.title,
          author: payload.author,
          userName: payload.user_name,
        });
      }
      return ok(result.data);
    }
    if (plan.table === "books" && plan.action === "delete") {
      const idFilter = plan.filters.find((f: any) => f.op === "eq" && f.column === "id");
      if (idFilter) {
        const target = await db
          .from("books")
          .select("image_url")
          .eq("group_name", group)
          .eq("id", idFilter.value)
          .maybeSingle();
        const url = target.data?.image_url;
        if (typeof url === "string" && url.includes("/storage/v1/object/public/book-photos/")) {
          const path = url.split("/storage/v1/object/public/book-photos/")[1]?.split("?")[0];
          if (path && path.startsWith(`${group}/`)) {
            await db.storage.from("book-photos").remove([decodeURIComponent(path)]);
          }
        }
      }
    }
    let query: any = db.from(plan.table);
    if (plan.action === "select")
      query = query.select(
        plan.columns,
        plan.count ? { count: "exact" } : undefined,
      );
    else if (plan.action === "insert") {
      // Book timestamps are server-owned; clients cannot submit or change them.
      const rows = plan.table === "books"
        ? plan.rows.map((row) => ({ ...row, created_at: new Date().toISOString() }))
        : plan.rows;
      query = query.insert(rows);
    }
    else if (plan.action === "upsert")
      query = query.upsert(plan.rows, { onConflict: plan.conflict });
    else if (plan.action === "update") query = query.update(plan.rows[0]);
    else query = query.delete();
    // Always inject server-authorized group, including requests that filter only by id.
    if (
      !["insert", "upsert"].includes(plan.action) &&
      !(plan.table === "book_covers" && plan.action === "select")
    )
      query = query.eq("group_name", group);
    for (const filter of plan.filters) {
      if (filter.op === "not")
        query = query.not(filter.column, filter.operator, filter.value);
      else query = query[filter.op](filter.column, filter.value);
    }
    if (plan.returning) query = query.select(plan.columns);
    if (plan.action === "select") {
      for (const order of plan.orders)
        query = query.order(order.column, { ascending: order.ascending });
      query = query.range(plan.range[0], plan.range[1]);
    }
    if (plan.single) query = query[plan.single]();
    const result = await query;
    if (result.error)
      throw new ApiError(
        "데이터를 처리하지 못했습니다. 입력 내용을 확인해 주세요.",
        400,
      );
    if (plan.table === "books" && plan.action === "insert" && plan.rows[0]) {
      await sendNewReviewPush(group, {
        title: plan.rows[0].title,
        author: plan.rows[0].author,
        userName: plan.rows[0].user_name,
      });
    }
    if (
      ["book_disputes", "disputes"].includes(plan.table) &&
      plan.action === "insert" &&
      plan.rows[0]
    ) {
      const row = plan.rows[0];
      let bookTitle = row.title || row.book_title || null;
      if (!bookTitle && row.book_id) {
        const bookInfo = await db
          .from("books")
          .select("title")
          .eq("group_name", group)
          .eq("id", row.book_id)
          .maybeSingle();
        bookTitle = bookInfo.data?.title ?? null;
      }
      await sendNewDisputePush(group, {
        bookTitle,
        userName: row.user_name || row.challenger_name || row.author_name,
        reason: row.reason || row.content || row.claim,
      });
    }
    return ok(result.data, plan.count ? result.count : undefined);
  } catch (error) {
    return fail(error);
  }
}
