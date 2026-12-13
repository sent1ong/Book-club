"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { secureClient as supabase } from "../security/client";

export interface BookshelfReviewItem {
  id: number;
  user_name: string;
  title: string;
  author: string;
  review: string;
  genre: string;
  rating: string;
  group_name: string;
  is_favorite?: boolean;
  is_revisit?: boolean;
  created_at?: string;
}

interface BookCoverRow {
  id?: string;
  group_name: string;
  work_key: string;
  title: string;
  author: string;
  genre: string;
  cover_url: string;
  updated_by?: string | null;
  updated_at?: string;
}

interface GroupedWork {
  workKey: string;
  title: string;
  author: string;
  genre: string;
  reviews: BookshelfReviewItem[];
  avgRating: number;
  latestDate: string;
  members: string[];
  coverUrl?: string;
  isOwnGroupCover?: boolean;
}

interface BookshelfModalProps {
  open: boolean;
  onClose: () => void;
  groupName: string;
  reviews: BookshelfReviewItem[];
  userList: string[];
  currentUser: string;
  compressAndUploadPhoto: (group: string, file: File) => Promise<string>;
  deleteUploadedPhoto: (group: string, url: string) => Promise<void>;
  onJumpToReview?: (reviewId: number) => void;
  playSound?: () => void;
}

export function makeWorkKey(title: string, author: string, genre: string): string {
  const clean = (s: string) =>
    (s || "")
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");

  const normTitle = clean(title);
  const normAuthor = clean(author);
  const normGenre = clean(genre || "기타");
  return `${normTitle}::${normAuthor}::${normGenre}`;
}

function getKstYear(dateStr?: string): string {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (!Number.isNaN(d.getTime())) {
    const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
    return String(kst.getUTCFullYear());
  }
  return dateStr.slice(0, 4);
}

function parseRatingScore(rating: string | number | null | undefined): number {
  if (rating === null || rating === undefined) return 0;
  const str = String(rating).trim();
  if (!str) return 0;

  const numMatch = str.match(/\d+(\.\d+)?/);
  if (numMatch) {
    const val = parseFloat(numMatch[0]);
    if (!Number.isNaN(val) && val > 0) return val;
  }

  const fullStars = (str.match(/★/g) || []).length;
  const halfStars = (str.match(/[½⯪]/g) || []).length * 0.5;
  if (fullStars > 0 || halfStars > 0) {
    return fullStars + halfStars;
  }

  return 0;
}

function getGenreBadgeStyle(genre: string): { bg: string; text: string; border: string } {
  const g = (genre || "").trim();
  if (g === "영화") {
    return { bg: "bg-[#fee2e2]", text: "text-[#991b1b]", border: "border-[#fca5a5]" };
  }
  if (g === "드라마") {
    return { bg: "bg-[#cffafe]", text: "text-[#155e75]", border: "border-[#67e8f9]" };
  }
  if (g === "애니메이션") {
    return { bg: "bg-[#fce7f3]", text: "text-[#9d174d]", border: "border-[#f9a8d4]" };
  }
  if (g.includes("웹소설") || g.includes("소설")) {
    return { bg: "bg-[#e8f0fe]", text: "text-[#174ea6]", border: "border-[#c2d7fa]" };
  }
  if (g.includes("웹툰") || g.includes("만화")) {
    return { bg: "bg-[#fce8e6]", text: "text-[#a50e0e]", border: "border-[#f6aea9]" };
  }
  if (g.includes("오디오") || g.includes("드씨")) {
    return { bg: "bg-[#f3e8fd]", text: "text-[#681da8]", border: "border-[#d7aefb]" };
  }
  return { bg: "bg-[#e6f4ea]", text: "text-[#137333]", border: "border-[#ceead6]" };
}

function getFallbackCoverColor(genre: string): string {
  const g = (genre || "").trim();
  if (g === "영화") return "from-[#7f1d1d] to-[#dc2626]";
  if (g === "드라마") return "from-[#164e63] to-[#0891b2]";
  if (g === "애니메이션") return "from-[#831843] to-[#db2777]";
  if (g.includes("웹소설") || g.includes("소설")) return "from-[#1e3a8a] to-[#3b82f6]";
  if (g.includes("웹툰") || g.includes("만화")) return "from-[#881337] to-[#e11d48]";
  if (g.includes("오디오") || g.includes("드씨")) return "from-[#4c1d95] to-[#8b5cf6]";
  return "from-[#14532d] to-[#16a34a]";
}

export function BookshelfModal({
  open,
  onClose,
  groupName,
  reviews,
  userList,
  currentUser,
  compressAndUploadPhoto,
  deleteUploadedPhoto,
  onJumpToReview,
  playSound,
}: BookshelfModalProps) {
  const [coversMap, setCoversMap] = useState<Record<string, BookCoverRow>>({});
  const [loadingCovers, setLoadingCovers] = useState(false);

  // 필터 & 정렬 상태
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [selectedMember, setSelectedMember] = useState<string>("all");
  const [selectedGenre, setSelectedGenre] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"latest" | "oldest" | "rating" | "title" | "missing">("latest");
  const [searchQuery, setSearchQuery] = useState("");

  // 한 줄(선반)당 작품 수 반응형 계산
  const [colsPerShelf, setColsPerShelf] = useState(4);

  useEffect(() => {
    const updateCols = () => {
      const w = window.innerWidth;
      if (w < 480) setColsPerShelf(3);
      else if (w < 768) setColsPerShelf(4);
      else setColsPerShelf(5);
    };
    updateCols();
    window.addEventListener("resize", updateCols);
    return () => window.removeEventListener("resize", updateCols);
  }, []);

  // 작품 상세 모달
  const [detailWorkKey, setDetailWorkKey] = useState<string | null>(null);

  // 표지 등록/수정 서브 모달
  const [editingWork, setEditingWork] = useState<GroupedWork | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 전체 표지 목록 불러오기 (내 모임 표지 우선, 없으면 다른 모임의 동일 매체·작품 표지 공유)
  const fetchCovers = async () => {
    if (!groupName) return;
    setLoadingCovers(true);
    try {
      const { data, error } = await supabase
        .from("book_covers")
        .select("*")
        .order("updated_at", { ascending: false })
        .range(0, 999);

      if (!error && Array.isArray(data)) {
        const map: Record<string, BookCoverRow> = {};

        // 1차: 다른 모임의 공용 표지 먼저 채우기 (제목::작가·감독::장르 일치 시)
        for (const row of data as BookCoverRow[]) {
          if (row.group_name !== groupName && row.work_key && !map[row.work_key]) {
            map[row.work_key] = row;
          }
        }

        // 2차: 현재 접속한 모임에서 직접 등록한 표지로 덮어쓰기 (최우선)
        for (const row of data as BookCoverRow[]) {
          if (row.group_name === groupName && row.work_key) {
            map[row.work_key] = row;
          }
        }

        setCoversMap(map);
      }
    } finally {
      setLoadingCovers(false);
    }
  };

  useEffect(() => {
    if (open) {
      fetchCovers();
    } else {
      setDetailWorkKey(null);
      closeEditModal();
    }
  }, [open, groupName]);

  const availableYears = useMemo(() => {
    const years = new Set<string>();
    for (const r of reviews) {
      const y = getKstYear(r.created_at);
      if (/^\d{4}$/.test(y) && parseInt(y, 10) >= 2026) years.add(y);
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [reviews]);

  const availableGenres = useMemo(() => {
    const genres = new Set<string>();
    for (const r of reviews) {
      if (r.genre && r.genre.trim()) genres.add(r.genre.trim());
    }
    return Array.from(genres).sort();
  }, [reviews]);

  const groupedWorks = useMemo(() => {
    const filtered = reviews.filter((r) => {
      if (selectedYear !== "all" && getKstYear(r.created_at) !== selectedYear) {
        return false;
      }
      if (selectedMember !== "all" && r.user_name !== selectedMember) {
        return false;
      }
      if (selectedGenre !== "all" && (r.genre || "").trim() !== selectedGenre) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchTitle = (r.title || "").toLowerCase().includes(q);
        const matchAuthor = (r.author || "").toLowerCase().includes(q);
        if (!matchTitle && !matchAuthor) return false;
      }
      return true;
    });

    const map = new Map<string, GroupedWork>();

    for (const r of filtered) {
      const key = makeWorkKey(r.title, r.author, r.genre);
      const matchedCover = coversMap[key];
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          workKey: key,
          title: r.title.trim(),
          author: (r.author || "").trim(),
          genre: (r.genre || "기타").trim(),
          reviews: [r],
          avgRating: parseRatingScore(r.rating),
          latestDate: r.created_at || "",
          members: [r.user_name],
          coverUrl: matchedCover?.cover_url,
          isOwnGroupCover: matchedCover?.group_name === groupName,
        });
      } else {
        existing.reviews.push(r);
        if (!existing.members.includes(r.user_name)) {
          existing.members.push(r.user_name);
        }
        if ((r.created_at || "") > existing.latestDate) {
          existing.latestDate = r.created_at || "";
        }
        const validRatings = existing.reviews
          .map((item) => parseRatingScore(item.rating))
          .filter((n) => n > 0);
        existing.avgRating =
          validRatings.length > 0
            ? validRatings.reduce((a, b) => a + b, 0) / validRatings.length
            : 0;
      }
    }

    const list = Array.from(map.values());

    list.sort((a, b) => {
      if (sortBy === "oldest") {
        return a.latestDate.localeCompare(b.latestDate);
      }
      if (sortBy === "missing") {
        const aMissing = a.coverUrl ? 1 : 0;
        const bMissing = b.coverUrl ? 1 : 0;
        if (aMissing !== bMissing) return aMissing - bMissing;
        return b.latestDate.localeCompare(a.latestDate);
      }
      if (sortBy === "rating") {
        if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
        return b.latestDate.localeCompare(a.latestDate);
      }
      if (sortBy === "title") {
        return a.title.localeCompare(b.title, "ko");
      }
      return b.latestDate.localeCompare(a.latestDate);
    });

    return list;
  }, [
    reviews,
    coversMap,
    groupName,
    selectedYear,
    selectedMember,
    selectedGenre,
    searchQuery,
    sortBy,
  ]);

  // 선반 줄(행) 단위로 분할
  const shelfRows = useMemo(() => {
    const rows: GroupedWork[][] = [];
    for (let i = 0; i < groupedWorks.length; i += colsPerShelf) {
      rows.push(groupedWorks.slice(i, i + colsPerShelf));
    }
    return rows;
  }, [groupedWorks, colsPerShelf]);

  const activeDetailWork = useMemo(() => {
    if (!detailWorkKey) return null;
    return groupedWorks.find((w) => w.workKey === detailWorkKey) || null;
  }, [detailWorkKey, groupedWorks]);

  // 표지 수정 모달 열기 / 닫기
  const openEditModal = (work: GroupedWork) => {
    setEditingWork(work);
    setUrlInput(work.coverUrl || "");
    setPreviewFile(null);
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(null);
    }
  };

  const closeEditModal = () => {
    setEditingWork(null);
    setUrlInput("");
    setPreviewFile(null);
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(null);
    }
  };

  // 클립보드 Ctrl+V 붙여넣기 핸들러
  useEffect(() => {
    if (!editingWork) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            setPreviewFile(file);
            if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
            setPreviewObjectUrl(URL.createObjectURL(file));
            setUrlInput("");
            break;
          }
        }
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [editingWork, previewObjectUrl]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPreviewFile(file);
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    setPreviewObjectUrl(URL.createObjectURL(file));
    setUrlInput("");
  };

  const handleSaveCover = async () => {
    if (!editingWork) return;
    const trimmedUrl = urlInput.trim();
    if (!previewFile && !trimmedUrl) {
      alert("이미지를 붙여넣기(Ctrl+V)하거나 파일을 선택하거나 이미지 주소를 입력해 주세요.");
      return;
    }

    setUploading(true);
    try {
      let finalCoverUrl = trimmedUrl;
      if (previewFile) {
        finalCoverUrl = await compressAndUploadPhoto(groupName, previewFile);
      }

      const existingRow = coversMap[editingWork.workKey];
      const isOwnExisting = existingRow?.group_name === groupName;
      const previousUrl = isOwnExisting ? existingRow?.cover_url : undefined;

      const { error } = await supabase
        .from("book_covers")
        .upsert(
          {
            group_name: groupName,
            work_key: editingWork.workKey,
            title: editingWork.title,
            author: editingWork.author,
            genre: editingWork.genre,
            cover_url: finalCoverUrl,
            updated_by: currentUser || "멤버",
          },
          { onConflict: "group_name,work_key" },
        );

      if (error) {
        alert("표지 저장 실패: " + error.message);
        return;
      }

      if (previousUrl && previousUrl !== finalCoverUrl) {
        void deleteUploadedPhoto(groupName, previousUrl);
      }

      playSound?.();
      await fetchCovers();
      closeEditModal();
    } catch (err: any) {
      alert("표지 업로드 중 오류가 발생했습니다: " + (err?.message || ""));
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveCover = async () => {
    if (!editingWork) return;
    const existing = coversMap[editingWork.workKey];
    if (!existing?.id || existing.group_name !== groupName) {
      closeEditModal();
      return;
    }
    if (!confirm(`'${editingWork.title} (${editingWork.genre})' 표지를 삭제할까요?`)) return;

    setUploading(true);
    try {
      const { error } = await supabase
        .from("book_covers")
        .delete()
        .eq("id", existing.id);

      if (error) {
        alert("삭제 실패: " + error.message);
        return;
      }

      if (existing.cover_url) {
        void deleteUploadedPhoto(groupName, existing.cover_url);
      }

      playSound?.();
      await fetchCovers();
      closeEditModal();
    } finally {
      setUploading(false);
    }
  };

  if (!open) return null;

  const registeredCount = groupedWorks.filter((w) => !!w.coverUrl).length;
  const activePreviewSrc = previewObjectUrl || urlInput.trim() || null;

  return (
    <div
      data-bc-window="bookshelf"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-2 sm:p-4"
    >
      <div className="win-box w-full max-w-5xl bg-[#c0c0c0] p-1 flex flex-col h-[90vh] shadow-2xl">
        {/* 타이틀 바 */}
        <div className="desktop-titlebar win-title flex justify-between items-center px-2 py-1 bg-gradient-to-r from-[#000080] via-[#1084d0] to-[#000080] text-white font-bold text-xs select-none">
          <span className="flex items-center gap-1.5">
            <span>🗃️</span>
            <span>ARCHIVE.exe - 작품 표지 도감</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="win-btn px-1.5 py-0.5 text-black font-bold text-xs"
          >
            ✕
          </button>
        </div>

        {/* 상단 필터 툴바 */}
        <div className="p-2 bg-[#c0c0c0] border-b border-gray-500 flex flex-wrap items-center gap-1.5 text-xs">
          {availableYears.length > 1 && (
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="win-inset bg-white px-2 py-1 text-xs font-bold"
            >
              <option value="all">전체 연도</option>
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}년
                </option>
              ))}
            </select>
          )}

          <select
            value={selectedMember}
            onChange={(e) => setSelectedMember(e.target.value)}
            className="win-inset bg-white px-2 py-1 text-xs font-bold"
          >
            <option value="all">전체 멤버</option>
            {userList
              .filter((u) => u && u !== "전체")
              .map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
          </select>

          <select
            value={selectedGenre}
            onChange={(e) => setSelectedGenre(e.target.value)}
            className="win-inset bg-white px-2 py-1 text-xs font-bold"
          >
            <option value="all">매체/장르 전체</option>
            {availableGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="win-inset bg-white px-2 py-1 text-xs font-bold"
          >
            <option value="latest">정렬: 최신 감상순</option>
            <option value="oldest">정렬: 오래된 감상순</option>
            <option value="rating">정렬: 별점 높은순</option>
            <option value="title">정렬: 제목 가나다순</option>
            <option value="missing">정렬: 표지 미등록 우선</option>
          </select>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="작품명·작가/감독 검색..."
            className="win-inset bg-white px-2 py-1 text-xs flex-1 min-w-[130px]"
          />
        </div>

        {/* 선반 그리드 본문 */}
        <div
          className="flex-1 overflow-y-auto pt-5 pb-8 px-2 sm:px-6 win-inset"
          style={{
            background: "linear-gradient(180deg, #f3f3f5 0%, #e7e7eb 100%)",
          }}
        >
          {loadingCovers && groupedWorks.length === 0 ? (
            <div className="py-20 text-center text-xs font-bold text-gray-600">
              보관함 데이터를 불러오는 중...
            </div>
          ) : groupedWorks.length === 0 ? (
            <div className="py-20 text-center text-xs font-bold text-gray-600">
              조건에 맞는 작품이 없습니다.
            </div>
          ) : (
            <div className="space-y-7 sm:space-y-9">
              {shelfRows.map((row, rowIdx) => (
                <div key={rowIdx} className="relative">
                  {/* 선반 위에 나란히 서 있는 작품 줄 */}
                  <div
                    className="grid gap-3 sm:gap-5 px-3 sm:px-5 items-end relative z-10"
                    style={{
                      gridTemplateColumns: `repeat(${colsPerShelf}, minmax(0, 1fr))`,
                    }}
                  >
                    {row.map((work) => {
                      // 1) 표지가 등록된 경우: 순수 표지 실물만 선반 위에 세워짐
                      if (work.coverUrl) {
                        return (
                          <div
                            key={work.workKey}
                            onClick={() => setDetailWorkKey(work.workKey)}
                            title={`${work.title} (${work.genre}) - 클릭하여 상세 및 표지 수정`}
                            className="group cursor-pointer flex flex-col items-center justify-end transition-transform duration-150 hover:-translate-y-1.5"
                          >
                            <div className="w-full max-w-[148px] aspect-[2/3] flex items-end justify-center relative">
                              <img
                                src={work.coverUrl}
                                alt={`${work.title} (${work.genre}) 표지`}
                                className="max-w-full max-h-full w-auto h-auto object-contain rounded-[1px] bg-white"
                                style={{
                                  boxShadow:
                                    "0 4px 10px rgba(0, 0, 0, 0.28), 0 1px 3px rgba(0, 0, 0, 0.2), -2px 0 4px rgba(0, 0, 0, 0.08)",
                                }}
                                loading="lazy"
                              />
                            </div>
                          </div>
                        );
                      }

                      // 2) 표지 등록 전: 쉽게 알아보고 등록할 수 있도록 장르/제목/작가·감독/등록버튼 표시
                      const badge = getGenreBadgeStyle(work.genre);
                      const fallbackGradient = getFallbackCoverColor(work.genre);
                      return (
                        <div
                          key={work.workKey}
                          onClick={() => openEditModal(work)}
                          title={`${work.title} (${work.genre}) - 클릭하여 표지 등록`}
                          className="group cursor-pointer flex flex-col items-center justify-end transition-transform duration-150 hover:-translate-y-1"
                        >
                          <div
                            className="w-full max-w-[148px] aspect-[2/3] flex flex-col bg-[#faf8f2] border border-[#c4bda9] overflow-hidden rounded-[2px]"
                            style={{
                              boxShadow:
                                "0 4px 10px rgba(0, 0, 0, 0.22), 0 1px 3px rgba(0, 0, 0, 0.16)",
                            }}
                          >
                            {/* 상단 매체/장르 띠 */}
                            <div
                              className={`px-1.5 py-0.5 text-[9px] sm:text-[10px] font-extrabold flex items-center justify-between border-b shrink-0 ${badge.bg} ${badge.text} ${badge.border}`}
                            >
                              <span className="truncate">{work.genre || "작품"}</span>
                              <span className="shrink-0 opacity-80">
                                {work.members.length > 1
                                  ? `👥${work.members.length}`
                                  : work.members[0]}
                              </span>
                            </div>

                            {/* 중앙 제목 & 등록 유도 */}
                            <div
                              className={`flex-1 bg-gradient-to-br ${fallbackGradient} text-white p-2 flex flex-col justify-between min-h-0`}
                            >
                              <span className="text-[8px] uppercase tracking-widest opacity-70 font-mono">
                                NO COVER
                              </span>
                              <div className="font-black text-[11px] sm:text-xs leading-snug line-clamp-3 break-keep text-center">
                                {work.title}
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditModal(work);
                                }}
                                className="w-full text-[9px] sm:text-[10px] font-bold text-center bg-black/35 hover:bg-black/55 rounded px-1 py-0.5 transition-colors"
                              >
                                + 표지등록
                              </button>
                            </div>

                            {/* 하단 작가/감독명 띠 */}
                            <div className="px-1.5 py-0.5 bg-[#f7f4eb] border-t border-[#e2dccb] text-[9px] sm:text-[10px] text-gray-700 font-semibold text-center truncate shrink-0">
                              {work.author || "작가/감독 미상"}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 입체감 있는 가로 선반 받침대 (Shelf Ledge) */}
                  <div className="relative z-0 -mt-[1px] pointer-events-none select-none">
                    {/* 선반 윗면 (사다리꼴 원근감) */}
                    <div
                      className="h-3 mx-0.5 sm:mx-1"
                      style={{
                        background:
                          "linear-gradient(180deg, #d8d8de 0%, #f8f8fa 55%, #ffffff 100%)",
                        clipPath: "polygon(10px 0%, calc(100% - 10px) 0%, 100% 100%, 0% 100%)",
                      }}
                    />
                    {/* 선반 앞면 두께 */}
                    <div
                      className="h-2.5 rounded-b-[2px]"
                      style={{
                        background:
                          "linear-gradient(180deg, #ffffff 0%, #e4e4e9 65%, #c5c5ce 100%)",
                        boxShadow:
                          "0 6px 12px -2px rgba(0, 0, 0, 0.25), 0 2px 4px rgba(0, 0, 0, 0.14)",
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 하단 상태 표시줄 */}
        <div className="px-2.5 py-1.5 bg-[#c0c0c0] border-t border-white flex flex-wrap justify-between items-center text-[11px] text-gray-800 font-semibold gap-2">
          <div>
            총 <span className="font-bold text-[#000080]">{groupedWorks.length}종</span> 작품 (매체별 구분) · 표지 등록{" "}
            <span className="font-bold text-emerald-800">{registeredCount}종</span> / 미등록{" "}
            <span className="font-bold text-rose-700">{groupedWorks.length - registeredCount}종</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="win-btn px-4 py-0.5 font-bold text-xs"
          >
            닫기
          </button>
        </div>
      </div>

      {/* ✨ 작품 상세 리뷰 모달 (표지 클릭 시 모든 정보 & 표지 수정 통합) */}
      {activeDetailWork && (
        <div
          onClick={() => setDetailWorkKey(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-3"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="win-box w-full max-w-lg bg-[#c0c0c0] p-1 flex flex-col max-h-[82vh] shadow-2xl"
          >
            <div className="win-title flex justify-between items-center px-2 py-1 bg-[#000080] text-white font-bold text-xs">
              <span className="truncate">
                ✨ {activeDetailWork.title} [{activeDetailWork.genre}]
              </span>
              <button
                type="button"
                onClick={() => setDetailWorkKey(null)}
                className="win-btn px-1.5 py-0.5 text-black font-bold text-xs"
              >
                ✕
              </button>
            </div>

            <div className="p-3 bg-white flex-1 overflow-y-auto space-y-3">
              <div className="flex gap-3 items-start border-b border-gray-200 pb-3">
                <div className="w-24 aspect-[2/3] bg-[#faf8f2] border border-gray-300 shrink-0 flex items-center justify-center p-1 shadow-xs">
                  {activeDetailWork.coverUrl ? (
                    <img
                      src={activeDetailWork.coverUrl}
                      alt={activeDetailWork.title}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <span className="text-[10px] text-gray-400 text-center">표지 없음</span>
                  )}
                </div>
                <div className="flex-1 min-w-0 space-y-1">
                  <span className="inline-block px-1.5 py-0.5 text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                    {activeDetailWork.genre}
                  </span>
                  <h3 className="font-black text-base text-gray-900 break-keep">
                    {activeDetailWork.title}
                  </h3>
                  <p className="text-xs text-gray-600">
                    {["영화", "드라마", "애니메이션"].includes(activeDetailWork.genre)
                      ? "감독/작가"
                      : "작가"}
                    : {activeDetailWork.author || "미상"}
                  </p>
                  <p className="text-xs font-bold text-amber-600">
                    평균 별점:{" "}
                    {activeDetailWork.avgRating > 0
                      ? `★ ${activeDetailWork.avgRating.toFixed(1)}`
                      : "없음"}{" "}
                    ({activeDetailWork.reviews.length}개 기록)
                  </p>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(activeDetailWork)}
                      className="win-btn px-2.5 py-1 text-xs font-bold"
                    >
                      🖼️ {activeDetailWork.coverUrl ? "표지 변경 / 삭제" : "표지 등록"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-bold text-gray-700">모임원 감상 기록</div>
                {activeDetailWork.reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="p-2.5 bg-gray-50 border border-gray-200 text-xs space-y-1"
                  >
                    <div className="flex justify-between items-center">
                      <span className="font-extrabold text-[#000080]">
                        {rev.user_name} · ★ {rev.rating}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-gray-500">
                          {rev.created_at ? rev.created_at.slice(0, 10) : ""}
                        </span>
                        {onJumpToReview && (
                          <button
                            type="button"
                            onClick={() => {
                              setDetailWorkKey(null);
                              onClose();
                              onJumpToReview(rev.id);
                            }}
                            className="win-btn px-1.5 py-0.5 text-[10px] font-bold"
                          >
                            원문 이동
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-gray-800 whitespace-pre-wrap leading-relaxed">
                      {rev.review}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 🖼️ 표지 등록 / 수정 모달 */}
      {editingWork && (
        <div
          onClick={closeEditModal}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-3"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="win-box w-full max-w-md bg-[#c0c0c0] p-1 flex flex-col shadow-2xl"
          >
            <div className="win-title flex justify-between items-center px-2 py-1 bg-[#000080] text-white font-bold text-xs">
              <span className="truncate">
                🖼️ 표지 등록 - {editingWork.title} ({editingWork.genre})
              </span>
              <button
                type="button"
                onClick={closeEditModal}
                className="win-btn px-1.5 py-0.5 text-black font-bold text-xs"
              >
                ✕
              </button>
            </div>

            <div className="p-3 bg-[#c0c0c0] space-y-3 text-xs">
              <div className="p-2 bg-yellow-50 border border-yellow-300 text-[11px] text-amber-950 leading-relaxed">
                💡 <b>[{editingWork.genre}]</b> 매체 전용 표지로 등록됩니다. 리디·카카페·문피아 등에서 표지를 복사한 뒤 이 창에서 바로 <b>Ctrl+V</b>를 누르세요!
              </div>

              {/* 미리보기 프레임 */}
              <div className="flex justify-center">
                <div className="w-36 aspect-[2/3] bg-[#faf8f2] border-2 border-[#b8b09c] flex flex-col shadow">
                  <div className="px-2 py-0.5 text-[9px] font-bold bg-gray-200 text-gray-800 truncate">
                    {editingWork.genre}
                  </div>
                  <div className="flex-1 flex items-center justify-center p-1.5 bg-[#f2eee3] overflow-hidden">
                    {activePreviewSrc ? (
                      <img
                        src={activePreviewSrc}
                        alt="미리보기"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-[11px] text-gray-400 text-center px-2">
                        Ctrl+V 붙여넣기 또는 파일 선택
                      </span>
                    )}
                  </div>
                  <div className="px-2 py-0.5 text-[9px] text-gray-700 text-center border-t border-gray-300 truncate">
                    {editingWork.author || "작가/감독 미상"}
                  </div>
                </div>
              </div>

              {/* 파일 선택 & URL 입력 */}
              <div className="space-y-2">
                <div className="flex gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="win-btn px-3 py-1 font-bold text-xs flex-1"
                  >
                    📁 이미지 파일 선택
                  </button>
                </div>

                <div>
                  <label className="block text-[11px] font-bold mb-1">
                    또는 이미지 주소(URL) 직접 입력:
                  </label>
                  <input
                    type="text"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (e.target.value.trim()) {
                        setPreviewFile(null);
                        if (previewObjectUrl) {
                          URL.revokeObjectURL(previewObjectUrl);
                          setPreviewObjectUrl(null);
                        }
                      }
                    }}
                    placeholder="https://..."
                    className="win-inset bg-white w-full px-2 py-1 text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-between items-center pt-2 border-t border-gray-400">
                {editingWork.coverUrl && editingWork.isOwnGroupCover ? (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={handleRemoveCover}
                    className="win-btn px-2.5 py-1 text-xs font-bold text-red-700"
                  >
                    표지 삭제
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={closeEditModal}
                    className="win-btn px-3 py-1 text-xs font-bold"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={handleSaveCover}
                    className="win-btn px-4 py-1 text-xs font-bold text-[#000080]"
                  >
                    {uploading ? "저장 중..." : "저장하기"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
