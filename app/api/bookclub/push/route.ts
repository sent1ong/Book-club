import { NextRequest } from "next/server";
import webpush from "web-push";
import {
  admin,
  ApiError,
  authorize,
  fail,
  rateLimit,
  readBody,
} from "../../../security/server";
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

const ok = (data: unknown) =>
  Response.json({ data, error: null }, { headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  try {
    const body = await readBody(request);
    if (typeof body.group !== "string" || !isRegisteredGroup(body.group)) {
      throw new ApiError("등록되지 않은 모임입니다.", 404);
    }

    const [found] = await Promise.all([
      authorize(request, body.group),
      rateLimit(request, body.group, "push", 30),
    ]);
    const group = found.group_name;
    const db = admin();

    if (body.action === "unsubscribe") {
      if (typeof body.endpoint !== "string" || !body.endpoint) {
        throw new ApiError("구독 정보를 확인해 주세요.");
      }
      const { error } = await db
        .from("push_subscriptions")
        .delete()
        .eq("group_name", group)
        .eq("endpoint", body.endpoint);
      if (error) throw new ApiError("알림 해제를 처리하지 못했습니다.", 503);
      return ok(true);
    }

    if (body.action === "subscribe") {
      const ua = request.headers.get("user-agent") || "";
      if (/Windows NT|X11; Linux/i.test(ua)) {
        throw new ApiError("모바일 기기에서만 알림을 설정할 수 있어요.", 400);
      }

      const sub = body.subscription;
      const endpoint = sub?.endpoint;
      const p256dh = sub?.keys?.p256dh;
      const auth = sub?.keys?.auth;

      if (
        typeof endpoint !== "string" ||
        !endpoint.startsWith("https://") ||
        endpoint.length > 1000 ||
        typeof p256dh !== "string" ||
        !p256dh ||
        typeof auth !== "string" ||
        !auth
      ) {
        throw new ApiError("올바른 알림 구독 정보가 아닙니다.");
      }

      const userName =
        typeof body.userName === "string" && body.userName.trim()
          ? body.userName.trim().slice(0, 60)
          : null;

      const { error } = await db.from("push_subscriptions").upsert(
        {
          group_name: group,
          endpoint,
          p256dh,
          auth,
          user_name: userName,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "group_name,endpoint" },
      );

      if (error) throw new ApiError("알림 설정을 저장하지 못했습니다.", 503);
      return ok(true);
    }

    if (body.action === "notify") {
      if (
        !process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ||
        !process.env.VAPID_PRIVATE_KEY
      ) {
        throw new ApiError("서버에 VAPID 키가 설정되지 않았습니다.", 500);
      }

      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 80)
          : "📚 독서기록장 알림";
      const message =
        typeof body.body === "string" && body.body.trim()
          ? body.body.trim().slice(0, 200)
          : "";
      const excludeUser =
        typeof body.excludeUser === "string" ? body.excludeUser.trim() : "";

      let query = db
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth, user_name")
        .eq("group_name", group);

      if (excludeUser) {
        query = query.or(`user_name.is.null,user_name.neq.${excludeUser}`);
      }

      const { data: subs, error: subErr } = await query;
      if (subErr) throw new ApiError("알림 대상을 불러오지 못했습니다.", 503);

      const payload = JSON.stringify({
        title,
        body: message,
        url: `/?group=${encodeURIComponent(group)}`,
      });

      const expiredEndpoints: string[] = [];
      await Promise.allSettled(
        (subs || []).map(async (sub) => {
          try {
            await webpush.sendNotification(
              {
                endpoint: sub.endpoint,
                keys: { p256dh: sub.p256dh, auth: sub.auth },
              },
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

      return ok({ sent: (subs || []).length });
    }

    throw new ApiError("허용되지 않은 요청입니다.");
  } catch (error) {
    return fail(error);
  }
}
