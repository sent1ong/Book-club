import "server-only";
import webpush from "web-push";
import { admin } from "./server";

let vapidConfigured = false;

function ensureVapid() {
  if (vapidConfigured) return true;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:bookclub98@example.com";
  if (!publicKey || !privateKey) return false;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidConfigured = true;
  return true;
}

async function sendGroupPush(
  group: string,
  message: {
    title: string;
    body: string;
    excludeEndpoint?: string | null;
    skipChatDisabled?: boolean;
  },
) {
  try {
    if (!ensureVapid()) return;

    const { data: rows, error } = await admin()
      .from("push_subscriptions")
      .select("id,endpoint,p256dh,auth,chat_enabled")
      .eq("group_name", group);

    if (error || !rows?.length) return;

    let targets = message.excludeEndpoint
      ? rows.filter((row) => row.endpoint !== message.excludeEndpoint)
      : rows;

    if (message.skipChatDisabled) {
      targets = targets.filter((row) => row.chat_enabled !== false);
    }

    if (!targets.length) return;

    const payload = JSON.stringify({
      title: message.title,
      body: message.body,
      url: "/?" + new URLSearchParams({ group }).toString(),
    });

    const expiredIds: number[] = [];

    await Promise.allSettled(
      targets.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload,
          );
        } catch (err: any) {
          const status = err?.statusCode;
          if (status === 404 || status === 410) {
            expiredIds.push(sub.id);
          }
        }
      }),
    );

    if (expiredIds.length > 0) {
      await admin()
        .from("push_subscriptions")
        .delete()
        .in("id", expiredIds);
    }
  } catch {
    // 푸시 전송 실패가 글/댓글 저장 자체를 막지 않도록 무시합니다.
  }
}

export async function sendNewReviewPush(
  group: string,
  info: {
    title: string;
    author?: string | null;
    userName?: string | null;
    excludeEndpoint?: string | null;
  },
) {
  const who = info.userName?.trim() || "모임원";
  const book = info.author?.trim()
    ? `『${info.title}』 (${info.author})`
    : `『${info.title}』`;

  await sendGroupPush(group, {
    title: `📚 ${who}님의 새 리뷰`,
    body: `${book} 리뷰가 등록됐어요!`,
    excludeEndpoint: info.excludeEndpoint,
  });
}

export async function sendNewCommentPush(
  group: string,
  info: {
    bookTitle?: string | null;
    userName?: string | null;
    content?: string | null;
    isReply?: boolean;
  },
) {
  const who = info.userName?.trim() || "모임원";
  const book = info.bookTitle?.trim() ? `『${info.bookTitle}』` : "리뷰";
  const preview = (info.content || "").trim().slice(0, 40);

  await sendGroupPush(group, {
    title: info.isReply ? `↪️ ${who}님의 새 답글` : `💬 ${who}님의 새 댓글`,
    body: preview ? `${book} - "${preview}"` : `${book}에 새 댓글이 달렸어요!`,
  });
}

export async function sendNewDisputePush(
  group: string,
  info: {
    bookTitle?: string | null;
    userName?: string | null;
    reason?: string | null;
  },
) {
  const who = info.userName?.trim() || "모임원";
  const book = info.bookTitle?.trim() ? `『${info.bookTitle}』` : "도서";
  const preview = (info.reason || "").trim().slice(0, 40);

  await sendGroupPush(group, {
    title: `⚖️ ${who}님의 새 이의제기`,
    body: preview ? `${book} - "${preview}"` : `${book}에 이의제기가 등록됐어요!`,
  });
}

export async function sendNewChatPush(
  group: string,
  info: {
    userName?: string | null;
    content?: string | null;
    isSpoiler?: boolean;
  },
) {
  const who = info.userName?.trim() || "모임원";
  const preview = info.isSpoiler
    ? "스포일러가 포함된 새 메시지가 올라왔어요!"
    : (info.content || "").trim().slice(0, 40);

  await sendGroupPush(group, {
    title: `🔥 ${who}님의 불판 메시지`,
    body: preview ? `"${preview}"` : "불판에 새 메시지가 올라왔어요!",
    skipChatDisabled: true,
  });
}
