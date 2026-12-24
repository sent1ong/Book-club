"use client";
import React, { useEffect, useRef, useState } from "react";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { PetPopup } from "../pets/PetDiary";

export type ChatMessage = {
  id: number;
  user_name: string;
  content: string;
  reply_to_id: number | null;
  reply_to_user: string | null;
  reply_to_preview: string | null;
  is_spoiler: boolean;
  created_at: string;
};

const EMOJI_CATEGORIES = {
  "😀": [
    "😀","😃","😄","😁","😆","😅","🤣","😂","🙂","🙃","😉","😊","😇","🥰","😍","🤩",
    "😘","😗","😚","😙","🥲","😋","😛","😜","🤪","😝","🤑","🤗","🤭","🫢","🫣","🤫",
    "🤔","🫡","🤐","🤨","😐","😑","😶","😏","😒","🙄","😬","😮‍💨","🤥","😌","😔","😪",
    "🤤","😴","😷","🤒","🤕","🤢","🤮","🤧","🥵","🥶","🥴","😵","😵‍💫","🤯","🤠","🥳",
    "🥸","😎","🤓","🧐","😕","🫤","😟","🙁","☹️","😮","😯","😲","😳","🥺","🥹","😦",
    "😧","😨","😰","😥","😢","😭","😱","😖","😣","😞","😓","😩","😫","🥱","😤","😡",
    "😠","🤬","😈","👿","💀","☠️","💩","🤡","👹","👺","👻","👽","👾","🤖",
  ],
  "🫶": [
    "👋","🤚","🖐️","✋","🖖","👌","🤌","🤏","✌️","🤞","🫰","🤟","🤘","🤙","👈","👉",
    "👆","👇","☝️","👍","👎","✊","👊","🤛","🤜","👏","🙌","🫶","👐","🤲","🤝","🙏",
    "✍️","💅","🤳","💪","👀","👁️","👅","👄","🫦","💋","❤️","🧡","💛","💚","💙","💜",
    "🤎","🖤","🤍","💔","❤️‍🔥","❤️‍🩹","❣️","💕","💞","💓","💗","💖","💘","💝","💟","💯",
  ],
  "📚": [
    "🔥","✨","⭐","🌟","💫","⚡","💥","💢","💦","💨","🕳️","💤","🎉","🎊","🎈","🎁",
    "🏆","🥇","🚨","⚠️","❌","⭕","❓","❗","‼️","⁉️","✅","☑️","☕","🍵","🍺","🍷",
    "🍿","🍕","🍰","🍫","🍪","📖","📚","📘","📗","📕","📙","📓","📝","✏️","📌","🔍",
    "🎧","🎵","🎶","🎬","📺","🌙","☀️","🌈","☔","❄️","🌸","🍀","🐱","🐶","🐰","🐻",
    "🔪","🗡️","⚔️","🔫","💣","🧨","🪓","🏹","🪃","🛡️","🩸","⚰️","🪦","⛓️","🚬","🥃",
    "🔞","🌶️","🍑","🍆","🍒","🍌","🍓","🥵","😈","👅","🫦","💋","🛏️","🛁","🚿","🥀",
  ],
};

const EMOJI_TAB_LABELS: Record<keyof typeof EMOJI_CATEGORIES, string> = {
  "😀": "표정",
  "🫶": "손/하트",
  "📚": "독서/리액션",
};

const USER_COLORS = [
  "text-[#000080]", "text-[#9f3038]", "text-[#1e6f43]", "text-[#704b30]",
  "text-[#4b3869]", "text-[#0e6b7c]", "text-[#b84a00]", "text-[#a02050]",
];

function getMemberColor(name: string, members: string[]) {
  const idx = members.indexOf(name);
  if (idx !== -1) return USER_COLORS[idx % USER_COLORS.length];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return USER_COLORS[Math.abs(hash) % USER_COLORS.length];
}

function formatTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const realtimeClient =
  supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;

export function ChatModal({
  group,
  apiPath = "/api/data",
  members,
  defaultUser,
  globalNotifyEnabled = true,
  chatNotifyEnabled,
  onToggleChatNotify,
  onReadLatest,
  close,
}: {
  group: string;
  apiPath?: string;
  members: string[];
  defaultUser: string;
  globalNotifyEnabled?: boolean;
  chatNotifyEnabled: boolean;
  onToggleChatNotify: () => void;
  onReadLatest?: (latestId: number) => void;
  close: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [typingUsers, setTypingUsers] = useState<string[]>([]);

  const [searchInput, setSearchInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [authorFilter, setAuthorFilter] = useState("전체");

  const [member, setMember] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem(`bc98:chat-member:${group}`);
        if (saved && members.includes(saved)) return saved;
      } catch {}
    }
    return members.includes(defaultUser) ? defaultUser : (members[0] || "");
  });
  const [content, setContent] = useState("");
  const [password, setPassword] = useState("");
  const [isSpoiler, setIsSpoiler] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [emojiTab, setEmojiTab] = useState<keyof typeof EMOJI_CATEGORIES>("😀");
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<number, boolean>>({});
  const [sending, setSending] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const lastMsgIdRef = useRef(0);
  const memberRef = useRef(member);
  memberRef.current = member;

  const isNearBottom = () => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const scrollToBottom = (force = false) => {
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      if (force || isNearBottom()) {
        el.scrollTop = el.scrollHeight;
      }
    });
  };

  const callApi = async (payload: Record<string, unknown>) => {
    const res = await fetch(apiPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group, kind: "chat", ...payload }),
    });
    const json = await res.json();
    if (!res.ok || json.error) {
      const msg =
        typeof json.error === "string"
          ? json.error
          : json.error?.message || JSON.stringify(json.error) || "요청에 실패했습니다.";
      throw new Error(msg);
    }
    return json.data;
  };

  const fetchMessages = async (opts?: { beforeId?: number; scrollBottom?: boolean; silent?: boolean }) => {
    if (opts?.silent && inFlightRef.current) return;
    inFlightRef.current = true;
    if (!opts?.silent) {
      setLoading(true);
      setError("");
    }
    try {
      const data = await callApi({
        action: "read",
        before_id: opts?.beforeId,
        q: activeQuery,
        author: authorFilter,
      });
      const items: ChatMessage[] = data.items || [];
      setHasMore(Boolean(data.has_more));

      if (opts?.beforeId) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = items.filter((m) => !existingIds.has(m.id));
          return uniqueOlder.length ? [...uniqueOlder, ...prev] : prev;
        });
      } else {
        const newLatestId = items.length > 0 ? items[items.length - 1].id : 0;
        const hasNewMessage = newLatestId > lastMsgIdRef.current;

        setMessages((prev) => {
          if (
            prev.length === items.length &&
            prev.length > 0 &&
            prev[0].id === items[0].id &&
            prev[prev.length - 1].id === items[items.length - 1].id
          ) {
            return prev;
          }
          return items;
        });

        if (newLatestId > 0) lastMsgIdRef.current = Math.max(lastMsgIdRef.current, newLatestId);

        if (!activeQuery && authorFilter === "전체" && newLatestId > 0 && onReadLatest) {
          onReadLatest(newLatestId);
        }
        if (opts?.scrollBottom) {
          scrollToBottom(true);
        } else if (hasNewMessage) {
          scrollToBottom(false);
        }
      }
    } catch (e) {
      if (!opts?.silent) setError((e as Error).message);
    } finally {
      inFlightRef.current = false;
      if (!opts?.silent) setLoading(false);
    }
  };

  // 초기 로드 + 안전망 백그라운드 동기화 (WebSocket 끊김 대비)
  useEffect(() => {
    void fetchMessages({ scrollBottom: true });

    const syncSilent = () => {
      if (document.visibilityState === "visible" && !activeQuery && authorFilter === "전체") {
        void fetchMessages({ silent: true });
      }
    };

    const timer = setInterval(syncSilent, 4000);
    window.addEventListener("focus", syncSilent);
    document.addEventListener("visibilitychange", syncSilent);

    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", syncSilent);
      document.removeEventListener("visibilitychange", syncSilent);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, activeQuery, authorFilter]);

  // Supabase Realtime (Broadcast + Presence) 연결
  useEffect(() => {
    if (!realtimeClient) return;

    const channel = realtimeClient.channel(`bc-chat:${group}`, {
      config: {
        broadcast: { self: false },
        presence: { key: `${group}:${Math.random().toString(36).slice(2, 9)}` },
      },
    });

    channel
      .on("broadcast", { event: "new-message" }, ({ payload }) => {
        const incoming = payload as ChatMessage | undefined;
        if (!incoming || typeof incoming.id !== "number") return;
        lastMsgIdRef.current = Math.max(lastMsgIdRef.current, incoming.id);
        setMessages((prev) =>
          prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming],
        );
        if (onReadLatest) onReadLatest(incoming.id);
        scrollToBottom(false);
      })
      .on("broadcast", { event: "delete-message" }, ({ payload }) => {
        const id = (payload as { id?: number })?.id;
        if (typeof id !== "number") return;
        setMessages((prev) => prev.filter((m) => m.id !== id));
      })
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{ user_name?: string; typing?: boolean }>();
        const active = new Set<string>();
        Object.values(state).forEach((entries) => {
          entries.forEach((entry) => {
            if (entry.typing && entry.user_name && entry.user_name !== memberRef.current) {
              active.add(entry.user_name);
            }
          });
        });
        setTypingUsers(Array.from(active));
      })
      .subscribe();

    channelRef.current = channel;

    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      realtimeClient.removeChannel(channel);
      channelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group]);

  const updateTypingPresence = (isTyping: boolean) => {
    const ch = channelRef.current;
    if (!ch || !member) return;

    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }

    void ch.track({ user_name: member, typing: isTyping });

    if (isTyping) {
      typingTimerRef.current = setTimeout(() => {
        void ch.track({ user_name: memberRef.current, typing: false });
      }, 3000);
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || !member || !content.trim()) return;
    setSending(true);
    setError("");
    try {
      const created: ChatMessage = await callApi({
        action: "create",
        user_name: member,
        content: content.trim(),
        password: password || undefined,
        is_spoiler: isSpoiler,
        reply_to_id: replyTo?.id,
      });
      lastMsgIdRef.current = Math.max(lastMsgIdRef.current, created.id);
      setMessages((prev) =>
        prev.some((item) => item.id === created.id) ? prev : [...prev, created],
      );
      setContent("");
      setIsSpoiler(false);
      setReplyTo(null);
      setShowEmoji(false);
      updateTypingPresence(false);
      if (onReadLatest) onReadLatest(created.id);
      scrollToBottom(true);

      channelRef.current?.send({
        type: "broadcast",
        event: "new-message",
        payload: created,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const deleteMessage = async (msg: ChatMessage) => {
    const pw = window.prompt("작성할 때 입력한 4자리 비밀번호를 입력하세요.");
    if (!pw || !/^\d{4}$/.test(pw)) return;
    try {
      await callApi({ action: "delete", id: msg.id, password: pw });
      setMessages((prev) => prev.filter((item) => item.id !== msg.id));
      channelRef.current?.send({
        type: "broadcast",
        event: "delete-message",
        payload: { id: msg.id },
      });
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const effectiveNotify = globalNotifyEnabled && chatNotifyEnabled;

  return (
    <PetPopup title="CHAT.exe - 불판" close={close}>
      <div className="flex flex-col gap-2 w-full max-w-lg h-[72dvh] min-h-[380px] text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={!globalNotifyEnabled}
            onClick={onToggleChatNotify}
            title={globalNotifyEnabled ? "불판 채팅 알림만 켜거나 끕니다" : "전체 알림이 꺼져 있어 불판 알림도 꺼져 있습니다"}
            className={`win-btn px-2 py-0.5 whitespace-nowrap font-bold ${effectiveNotify ? "" : "opacity-75"}`}
          >
            {effectiveNotify ? "🔔 알림 ON" : "🔕 알림 OFF"}
          </button>

          <form
            className="flex-1 flex items-center gap-1 min-w-[140px]"
            onSubmit={(e) => {
              e.preventDefault();
              setActiveQuery(searchInput.trim());
            }}
          >
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="대화 검색..."
              className="win-inset bg-white px-1.5 py-0.5 flex-1 min-w-0"
            />
            <button type="submit" className="win-btn px-2 py-0.5 shrink-0">검색</button>
          </form>

          <select
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
            className="win-inset bg-white px-1 py-0.5 shrink-0"
            aria-label="작성자 필터"
          >
            <option value="전체">전체</option>
            {members.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>

        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto win-inset bg-white p-2 space-y-1.5">
          {hasMore && (
            <div className="text-center pb-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => messages[0] && fetchMessages({ beforeId: messages[0].id })}
                className="win-btn px-2 py-0.5 text-[11px]"
              >
                이전 대화 더 보기
              </button>
            </div>
          )}

          {messages.length === 0 && !loading && (
            <p className="text-gray-500 text-center py-6">아직 올라온 불판 대화가 없습니다.</p>
          )}

          {messages.map((msg) => {
            const isHidden = msg.is_spoiler && !revealedSpoilers[msg.id];
            return (
              <div key={msg.id} className="group flex items-start justify-between gap-1 leading-relaxed break-words [overflow-wrap:anywhere]">
                <div className="min-w-0 flex-1">
                  <span className="text-gray-400 mr-1">[{formatTime(msg.created_at)}]</span>
                  <strong className={`${getMemberColor(msg.user_name, members)} mr-1`}>{msg.user_name}:</strong>
                  {msg.reply_to_user && (
                    <span className="text-[11px] text-gray-500 mr-1">
                      (↩ {msg.reply_to_user}: {msg.reply_to_preview})
                    </span>
                  )}
                  {isHidden ? (
                    <button
                      type="button"
                      onClick={() => setRevealedSpoilers((prev) => ({ ...prev, [msg.id]: true }))}
                      className="win-btn px-1.5 py-0 text-[11px]"
                    >
                      🔒 [스포일러: 클릭하여 보기]
                    </button>
                  ) : (
                    <span>{msg.content}</span>
                  )}
                </div>
                <span className="shrink-0 inline-flex items-center gap-1 opacity-80">
                  <button type="button" onClick={() => setReplyTo(msg)} className="text-[10px] text-blue-700 hover:underline">
                    답장
                  </button>
                  <button type="button" onClick={() => deleteMessage(msg)} className="text-[10px] text-gray-500 hover:text-red-700" title="삭제">
                    ×
                  </button>
                </span>
              </div>
            );
          })}
        </div>

        {typingUsers.length > 0 && (
          <p className="text-[11px] text-gray-600 italic px-0.5 leading-none">
            ✍️ {typingUsers.join(", ")}님이 입력 중...
          </p>
        )}

        {error && <p role="alert" className="text-red-700">{error}</p>}

        <div className="relative space-y-1">
          {showEmoji && (
            <div className="absolute bottom-full left-0 mb-1 z-50 win-outset bg-[#c0c0c0] p-1 w-72 max-w-[90vw]">
              <div className="flex gap-0.5 mb-1">
                {(Object.keys(EMOJI_CATEGORIES) as Array<keyof typeof EMOJI_CATEGORIES>).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-label={EMOJI_TAB_LABELS[tab]}
                    onClick={() => setEmojiTab(tab)}
                    className={`win-btn px-2 py-0.5 text-sm flex-1 ${
                      emojiTab === tab ? "bg-white font-bold" : ""
                    }`}
                  >
                    {tab}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowEmoji(false)}
                  className="win-btn px-2 py-0.5 text-[10px] font-bold"
                  aria-label="이모지 창 닫기"
                >
                  ✕
                </button>
              </div>
              <div className="win-inset bg-white p-1 grid grid-cols-8 gap-0.5 max-h-44 overflow-y-auto">
                {EMOJI_CATEGORIES[emojiTab].map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      setContent((prev) => prev + emoji);
                      updateTypingPresence(true);
                    }}
                    className="w-7 h-7 flex items-center justify-center text-base hover:bg-[#e0e0e0]"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          )}

          {replyTo && (
            <div className="flex items-center justify-between bg-[#fff9e9] border border-gray-400 px-2 py-0.5 text-[11px]">
              <span className="truncate">↩ <strong>{replyTo.user_name}</strong>: {replyTo.content}</span>
              <button type="button" onClick={() => setReplyTo(null)} className="ml-2 font-bold">✕</button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={isSpoiler} onChange={(e) => setIsSpoiler(e.target.checked)} />
              스포주의
            </label>
            <button type="button" onClick={() => setShowEmoji((v) => !v)} className="win-btn px-1.5 py-0.5">
              🙂 이모지
            </button>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={password}
              onChange={(e) => setPassword(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              placeholder="삭제비번(선택)"
              className="win-inset bg-white px-1.5 py-0.5 w-24"
            />
          </div>

          <form onSubmit={send} className="flex items-stretch gap-1">
            <select
              value={member}
              onChange={(e) => {
                const next = e.target.value;
                setMember(next);
                try {
                  localStorage.setItem(`bc98:chat-member:${group}`, next);
                } catch {}
              }}
              className="win-inset bg-white px-1 py-1 shrink-0"
              aria-label="작성자 선택"
            >
              {members.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <input
              type="text"
              enterKeyHint="send"
              value={content}
              onChange={(e) => {
                const val = e.target.value;
                setContent(val);
                updateTypingPresence(val.trim().length > 0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  if (e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (!sending && content.trim()) {
                    e.currentTarget.form?.requestSubmit();
                  }
                }
              }}
              placeholder="불판에 한마디 남기기..."
              className="win-inset bg-white px-2 py-1 flex-1 min-w-0 text-base sm:text-xs"
            />
            <button type="submit" disabled={sending || !content.trim()} className="win-btn px-3 py-1 font-bold shrink-0">
              전송
            </button>
          </form>
        </div>
      </div>
    </PetPopup>
  );
}
