import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api } from "../api";
import { relativeTime } from "../types";

/**
 * פניות הצוות: תקלות ושדרוגים.
 *
 * מקום אחד שבו הצוות פותח פנייה, מדבר עליה, מצרף צילומי מסך,
 * וסוגר אותה כשטופלה. של הצוות בלבד: המסך קיים רק בפורטל הניהול,
 * והשרת מסרב לכל מי שאינו איש צוות.
 *
 * שני מצבים במסך אחד: רשימת הפניות, ופנייה פתוחה עם השיחה שלה.
 * השיחה מתרעננת מעצמה כל כמה שניות, כך ששניים שכותבים באותה
 * פנייה רואים זה את זה בלי לרענן.
 *
 * פנייה היא שיחה ולא טופס: אפשר לשאול, לענות, ולהשיב להודעה
 * מסוימת כך שברור על מה עונים. איזו פנייה פתוחה מוחזק במעטפת של
 * פורטל הניהול, כי ההתראה על הודעה חדשה פותחת פנייה מכל מסך.
 */

type Kind = "bug" | "upgrade" | "question";

interface TicketRow {
  id: string;
  number: number;
  kind: Kind;
  title: string;
  status: "open" | "closed";
  createdBy: string | null;
  createdAt: string;
  lastActivityAt: string;
  lastAuthor: string | null;
  closedAt: string | null;
  messages: number;
  /** הודעות של אחרים שנכתבו מאז שפתחתי את הפנייה. */
  unread?: number;
  /** פנייה פתוחה שההודעה האחרונה בה אינה שלי. */
  awaiting?: boolean;
}

interface Message {
  id: string;
  kind: "message" | "closed" | "reopened";
  body: string;
  at: string;
  author: string | null;
  mine: boolean;
  /** ההודעה שעליה משיבים, אם יש. */
  replyTo?: string | null;
  attachments: Array<{ id: string; mime: string; size: number }>;
}

interface Thread {
  ticket: {
    id: string;
    number: number;
    kind: Kind;
    title: string;
    status: "open" | "closed";
    createdBy: string | null;
    createdAt: string;
    closedBy: string | null;
    closedAt: string | null;
  };
  messages: Message[];
}

const BASE = "/api/portal/v1/platform/tickets";

const KIND_LABEL: Record<Kind, string> = { bug: "תקלה", upgrade: "שדרוג", question: "שאלה" };

const KIND_PICK: Record<Kind, string> = {
  bug: "תקלה: משהו לא עובד",
  upgrade: "שדרוג: משהו שכדאי להוסיף או לשפר",
  question: "שאלה: משהו שרוצים לברר או לדון בו",
};

const TITLE_HINT: Record<Kind, string> = {
  bug: "מה לא עובד, במשפט אחד",
  upgrade: "מה כדאי לעשות, במשפט אחד",
  question: "השאלה, במשפט אחד",
};

const BODY_HINT: Record<Kind, string> = {
  bug: "מה עשית, מה ציפית שיקרה, ומה קרה בפועל.",
  upgrade: "מה חסר היום, ולמי זה יעזור.",
  question: "מה צריך לדעת, ומה כבר ידוע.",
};

/** שורה אחת מהודעה, לציטוט שמעל תשובה. */
function snippet(m: Message): string {
  const line = m.body.replace(/\s+/g, " ").trim();

  if (line !== "") return line.length > 110 ? `${line.slice(0, 110)}…` : line;

  return m.attachments.length > 0 ? "צילום מסך" : "";
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 6;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const GONE = "איש צוות שהוסר";

function stamp(iso: string): string {
  return new Date(iso).toLocaleString("he-IL", {
    day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function fail(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

export function Tickets(props: {
  openId: string | null;
  onOpen: (id: string | null) => void;
  /** נשלחה הודעה או שהפנייה נסגרה או נפתחה: הספירה שבלשונית השתנתה. */
  onChanged?: () => void;
}): JSX.Element {
  const { openId, onOpen, onChanged } = props;

  return openId !== null
    // key: מעבר מפנייה לפנייה (למשל מהתראה) מתחיל מסך נקי, בלי טיוטה של הקודמת
    ? <TicketThread key={openId} id={openId} onBack={() => onOpen(null)} onChanged={onChanged} />
    : <TicketList onOpen={(id) => { onOpen(id); window.scrollTo({ top: 0 }); }} />;
}

// ───────────────────────────────────────────────────────────── כתיבה וצירוף

interface Pending {
  key: string;
  file: File;
  url: string;
}

/**
 * תיבת הכתיבה, עם צילומי המסך שמחכים לשליחה.
 *
 * צילום מצרפים בשלוש דרכים: הדבקה מהלוח (הדרך שבה צילום מסך מגיע
 * בפועל), גרירה אל התיבה, או בחירת קובץ. הצילומים עולים לשרת רק
 * בשליחה, כך שצילום שהוסר לפני כן לא עלה לשום מקום.
 */
function useComposer() {
  const [text, setText] = useState("");
  const [images, setImages] = useState<Pending[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  // כתובות התצוגה משוחררות כשהמסך נסגר
  const live = useRef<Pending[]>([]);
  live.current = images;

  useEffect(() => () => { for (const p of live.current) URL.revokeObjectURL(p.url); }, []);

  function add(files: Iterable<File>): void {
    const next: Pending[] = [];
    let refused: string | null = null;

    for (const file of files) {
      if (!IMAGE_TYPES.includes(file.type)) {
        refused = "אפשר לצרף רק תמונה: PNG, JPEG, WebP או GIF.";
      } else if (file.size > MAX_IMAGE_BYTES) {
        refused = "הצילום גדול מ-5 מ\"ב ולא צורף.";
      } else {
        next.push({ key: crypto.randomUUID(), file, url: URL.createObjectURL(file) });
      }
    }

    const room = Math.max(MAX_IMAGES - images.length, 0);

    if (next.length > room) refused = `אפשר לצרף עד ${MAX_IMAGES} צילומים בהודעה אחת.`;

    for (const dropped of next.slice(room)) URL.revokeObjectURL(dropped.url);

    setImages([...images, ...next.slice(0, room)]);
    setProblem(refused);
  }

  function remove(key: string): void {
    setImages((current) => {
      const gone = current.find((p) => p.key === key);

      if (gone) URL.revokeObjectURL(gone.url);

      return current.filter((p) => p.key !== key);
    });
  }

  function reset(): void {
    for (const p of images) URL.revokeObjectURL(p.url);

    setText("");
    setImages([]);
    setProblem(null);
  }

  /** מעלה את הצילומים ומחזיר את המזהים שלהם, לפי הסדר. */
  async function upload(): Promise<string[]> {
    const ids: string[] = [];

    for (const p of images) {
      const r = await api.upload<{ id: string }>(`${BASE}/attachments`, p.file);

      ids.push(r.id);
    }

    return ids;
  }

  return { text, setText, images, problem, add, remove, reset, upload };
}

function ComposerBox(props: {
  composer: ReturnType<typeof useComposer>;
  label: string;
  placeholder: string;
  rows: number;
  disabled: boolean;
  onSubmit?: () => void;
}): JSX.Element {
  const { composer, label, placeholder, rows, disabled, onSubmit } = props;
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  return (
    <div
      className={over ? "tk-compose over" : "tk-compose"}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        composer.add(Array.from(e.dataTransfer.files));
      }}
    >
      <textarea
        aria-label={label}
        placeholder={placeholder}
        rows={rows}
        value={composer.text}
        disabled={disabled}
        onChange={(e) => composer.setText(e.target.value)}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);

          // הדבקת טקסט רגילה ממשיכה כרגיל. רק הדבקה של תמונה נתפסת.
          if (files.length === 0) return;

          e.preventDefault();
          composer.add(files);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && onSubmit) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />

      {composer.images.length > 0 && (
        <ul className="tk-pending">
          {composer.images.map((p) => (
            <li key={p.key}>
              <img src={p.url} alt="צילום מסך שמחכה לשליחה" />
              <button
                type="button"
                className="tk-remove"
                aria-label="הסר את הצילום"
                disabled={disabled}
                onClick={() => composer.remove(p.key)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="tk-compose-foot">
        <input
          ref={picker}
          type="file"
          accept={IMAGE_TYPES.join(",")}
          multiple
          hidden
          onChange={(e) => {
            composer.add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />

        <button type="button" className="ghost" disabled={disabled} onClick={() => picker.current?.click()}>
          צרף צילום מסך
        </button>

        <span className="muted small">אפשר גם להדביק צילום (Ctrl+V) או לגרור אותו לכאן.</span>
      </div>

      {composer.problem !== null && <p className="error" style={{ margin: "8px 0 0" }}>{composer.problem}</p>}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── רשימת הפניות

function TicketList({ onOpen }: { onOpen: (id: string) => void }): JSX.Element {
  const [tickets, setTickets] = useState<TicketRow[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus] = useState<"mine" | "open" | "closed" | "all">("open");
  const [kind, setKind] = useState<Kind | "all">("all");

  const [creating, setCreating] = useState(false);
  const [newKind, setNewKind] = useState<Kind>("bug");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const composer = useComposer();

  // האם לשלוח לי דוא"ל על הודעות חדשות. null: עוד לא נטען, או שהמתג לא זמין
  const [mail, setMail] = useState<boolean | null>(null);
  const [mailBusy, setMailBusy] = useState(false);

  useEffect(() => {
    api.get<{ available: boolean; mail: boolean }>(`${BASE}/prefs`)
      .then((r) => setMail(r.available ? r.mail : null))
      .catch(() => setMail(null));
  }, []);

  async function toggleMail(next: boolean): Promise<void> {
    setMailBusy(true);
    setError(null);

    try {
      const r = await api.put<{ mail: boolean }>(`${BASE}/prefs`, { mail: next });

      setMail(r.mail);
    } catch (e) {
      setError(fail(e, "שמירת ההעדפה נכשלה"));
    } finally {
      setMailBusy(false);
    }
  }

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ available: boolean; tickets: TicketRow[] }>(BASE);

      setTickets(r.tickets);
      setAvailable(r.available);
      setError(null);
    } catch (e) {
      setError(fail(e, "טעינת הפניות נכשלה"));
    }
  }, []);

  useEffect(() => {
    void load();

    // פנייה שאיש צוות אחר פתח מופיעה בלי רענון
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);

    return () => window.clearInterval(timer);
  }, [load]);

  async function create(): Promise<void> {
    if (busy) return;

    if (title.trim().length < 3) {
      setFormError("חסרה כותרת.");
      return;
    }

    if (composer.text.trim() === "" && composer.images.length === 0) {
      setFormError("יש לתאר את הפנייה, או לצרף צילום מסך.");
      return;
    }

    setBusy(true);
    setFormError(null);

    try {
      const attachments = await composer.upload();

      const r = await api.post<{ id: string }>(BASE, {
        kind: newKind, title, body: composer.text, attachments,
      });

      composer.reset();
      setTitle("");
      setCreating(false);
      onOpen(r.id);
    } catch (e) {
      setFormError(fail(e, "פתיחת הפנייה נכשלה"));
    } finally {
      setBusy(false);
    }
  }

  const all = tickets ?? [];
  const openCount = all.filter((t) => t.status === "open").length;
  const closedCount = all.length - openCount;
  const mineCount = all.filter((t) => t.awaiting === true).length;

  const shown = all.filter((t) =>
    (status === "all" || (status === "mine" ? t.awaiting === true : t.status === status))
    && (kind === "all" || t.kind === kind));

  return (
    <>
      <div className="page-head">
        <h1>פניות הצוות</h1>
        <div className="spacer" />
        {!creating && available && (
          <button className="primary" onClick={() => setCreating(true)}>פנייה חדשה</button>
        )}
      </div>

      <p className="muted" style={{ margin: "0 0 16px", maxWidth: "70ch" }}>
        תקלות, שדרוגים ושאלות. כל פנייה היא שיחה: שואלים, עונים, מצרפים צילומי מסך,
        וסוגרים כשטופלה. רק אנשי הצוות רואים את המסך הזה.
      </p>

      {mail !== null && (
        <label className="check tk-mail">
          <input
            type="checkbox"
            checked={mail}
            disabled={mailBusy}
            onChange={(e) => void toggleMail(e.target.checked)}
          />
          <span>
            שלחו לי דוא"ל על הודעה חדשה בפניות
            <span className="muted small">
              {mail
                ? " · דוא\"ל אחד לכל פנייה, עד שפותחים אותה."
                : " · כבוי. ההתראה בפורטל ממשיכה לעבוד."}
            </span>
          </span>
        </label>
      )}

      {error !== null && <p className="error">{error}</p>}

      {!available && (
        <p className="warn-note">
          טבלאות הפניות עוד לא קיימות במסד (מיגרציה 0050). עד שהיא תרוץ אי אפשר לפתוח פניות.
        </p>
      )}

      {creating && (
        <div className="panel" style={{ marginBottom: 18 }}>
          <div className="panel-head"><h2>פנייה חדשה</h2></div>

          <div className="panel-body">
            <div className="tk-kinds" role="radiogroup" aria-label="סוג הפנייה">
              {(["bug", "upgrade", "question"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={newKind === k}
                  className={newKind === k ? "tk-pick on" : "tk-pick"}
                  disabled={busy}
                  onClick={() => setNewKind(k)}
                >
                  {KIND_PICK[k]}
                </button>
              ))}
            </div>

            <div className="field">
              <label htmlFor="tk-title">כותרת</label>
              <input
                id="tk-title"
                value={title}
                maxLength={160}
                disabled={busy}
                placeholder={TITLE_HINT[newKind]}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <ComposerBox
              composer={composer}
              label="תיאור הפנייה"
              placeholder={BODY_HINT[newKind]}
              rows={5}
              disabled={busy}
            />

            {formError !== null && <p className="error">{formError}</p>}

            <div className="tk-actions">
              <button className="primary" disabled={busy} onClick={() => void create()}>
                {busy ? "פותח…" : "פתח פנייה"}
              </button>
              <button
                className="ghost"
                disabled={busy}
                onClick={() => { composer.reset(); setTitle(""); setFormError(null); setCreating(false); }}
              >
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="tk-filters">
        <div className="tk-seg" role="group" aria-label="מצב הפנייה">
          {([
            ["mine", `מחכות לתגובה שלי (${mineCount})`],
            ["open", `פתוחות (${openCount})`],
            ["closed", `סגורות (${closedCount})`],
            ["all", "הכול"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              className={status === key ? "tk-pick on" : "tk-pick"}
              aria-pressed={status === key}
              onClick={() => setStatus(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="tk-seg" role="group" aria-label="סוג הפנייה">
          {([
            ["all", "כל הסוגים"], ["bug", "תקלות"], ["upgrade", "שדרוגים"], ["question", "שאלות"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              className={kind === key ? "tk-pick on" : "tk-pick"}
              aria-pressed={kind === key}
              onClick={() => setKind(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="panel">
        {tickets === null && error === null ? (
          <p className="muted tk-empty">טוען…</p>
        ) : shown.length === 0 ? (
          <p className="muted tk-empty">
            {all.length === 0
              ? "עוד לא נפתחה אף פנייה."
              : status === "open" ? "אין פניות פתוחות."
                : status === "mine" ? "אין פניות שמחכות לתגובה שלך."
                  : "אין פניות שמתאימות לסינון."}
          </p>
        ) : (
          <ul className="tk-list">
            {shown.map((t) => (
              <li key={t.id}>
                <button className="tk-row" onClick={() => onOpen(t.id)}>
                  <span className="tk-num">#{t.number}</span>

                  <span className={(t.unread ?? 0) > 0 ? "tk-main fresh" : "tk-main"}>
                    <b>{t.title}</b>
                    <span>
                      פתח: {t.createdBy ?? GONE}
                      {" · "}
                      {t.messages === 1 ? "הודעה אחת" : `${t.messages} הודעות`}
                      {" · "}
                      פעילות אחרונה {relativeTime(t.lastActivityAt)}
                      {t.lastAuthor !== null && ` (${t.lastAuthor})`}
                    </span>
                  </span>

                  {(t.unread ?? 0) > 0 && (
                    <span className="tk-new">
                      {t.unread === 1 ? "הודעה חדשה" : `${t.unread} חדשות`}
                    </span>
                  )}
                  {t.awaiting === true && <span className="tk-wait">מחכה לתגובה שלך</span>}
                  <span className={t.kind === "bug" ? "tag warn" : "tag"}>{KIND_LABEL[t.kind]}</span>
                  <span className={t.status === "open" ? "tag ok" : "tag"}>
                    {t.status === "open" ? "פתוחה" : "סגורה"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

// ───────────────────────────────────────────────────────────── פנייה אחת

function TicketThread({ id, onBack, onChanged }: {
  id: string;
  onBack: () => void;
  onChanged?: (() => void) | undefined;
}): JSX.Element {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const composer = useComposer();

  // ההודעה שעליה משיבים עכשיו, אם נבחרה
  const [replyTo, setReplyTo] = useState<Message | null>(null);

  const end = useRef<HTMLDivElement>(null);
  const seen = useRef(0);

  const load = useCallback(async () => {
    try {
      setThread(await api.get<Thread>(`${BASE}/${id}`));
      setError(null);
    } catch (e) {
      setError(fail(e, "טעינת הפנייה נכשלה"));
    }
  }, [id]);

  useEffect(() => {
    void load();

    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 8_000);

    return () => window.clearInterval(timer);
  }, [load]);

  // גלילה לסוף רק כשנוספה הודעה, ולא בכל רענון: מי שקורא למעלה לא נזרק למטה
  const count = thread?.messages.length ?? 0;

  useEffect(() => {
    if (count > seen.current) end.current?.scrollIntoView({ block: "nearest" });

    seen.current = count;
  }, [count]);

  async function send(): Promise<void> {
    if (busy) return;

    if (composer.text.trim() === "" && composer.images.length === 0) return;

    setBusy(true);
    setError(null);
    setNote(null);

    try {
      const attachments = await composer.upload();

      const r = await api.post<{ note?: string }>(`${BASE}/${id}/messages`, {
        body: composer.text, attachments, replyTo: replyTo?.id ?? null,
      });

      composer.reset();
      setReplyTo(null);
      setNote(r.note ?? null);
      await load();
      onChanged?.();
    } catch (e) {
      setError(fail(e, "שליחת ההודעה נכשלה"));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(action: "close" | "reopen"): Promise<void> {
    setBusy(true);
    setError(null);

    try {
      await api.post(`${BASE}/${id}/${action}`);
      await load();
      onChanged?.();
    } catch (e) {
      setError(fail(e, "הפעולה נכשלה"));
    } finally {
      setBusy(false);
    }
  }

  if (thread === null) {
    return (
      <>
        <div className="page-head">
          <button className="ghost" onClick={onBack}>→ כל הפניות</button>
        </div>
        {error !== null ? <p className="error">{error}</p> : <p className="muted">טוען…</p>}
      </>
    );
  }

  const t = thread.ticket;
  const open = t.status === "open";

  const byId = new Map(thread.messages.map((m) => [m.id, m]));

  /** מביא את ההודעה המצוטטת אל המסך ומסמן אותה לרגע. */
  function jumpTo(messageId: string): void {
    const el = document.getElementById(`tk-m-${messageId}`);

    if (el === null) return;

    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    window.setTimeout(() => el.classList.remove("flash"), 1400);
  }

  function startReply(m: Message): void {
    setReplyTo(m);
    document.querySelector<HTMLTextAreaElement>(".tk-reply textarea")?.focus();
  }

  return (
    <>
      <div className="page-head tk-head">
        <button className="ghost" onClick={onBack}>→ כל הפניות</button>
        <div className="spacer" />
        {open ? (
          <button disabled={busy} onClick={() => void setStatus("close")}>סגור פנייה</button>
        ) : (
          <button disabled={busy} onClick={() => void setStatus("reopen")}>פתח מחדש</button>
        )}
      </div>

      <h1 className="tk-title">
        <span className="tk-num">#{t.number}</span> {t.title}
      </h1>

      <p className="tk-meta">
        <span className={t.kind === "bug" ? "tag warn" : "tag"}>{KIND_LABEL[t.kind]}</span>
        <span className={open ? "tag ok" : "tag"}>{open ? "פתוחה" : "סגורה"}</span>
        <span className="muted small">
          נפתחה בידי {t.createdBy ?? GONE}, {stamp(t.createdAt)}
          {!open && t.closedAt !== null && ` · נסגרה בידי ${t.closedBy ?? GONE}, ${stamp(t.closedAt)}`}
        </span>
      </p>

      <div className="panel tk-thread" aria-live="polite">
        {thread.messages.map((m) =>
          m.kind !== "message" ? (
            <p key={m.id} className="tk-event">
              {m.kind === "closed" ? "הפנייה נסגרה" : "הפנייה נפתחה מחדש"} בידי {m.author ?? GONE}
              {" · "}{stamp(m.at)}
            </p>
          ) : (
            <div key={m.id} id={`tk-m-${m.id}`} className={m.mine ? "tk-msg mine" : "tk-msg"}>
              <div className="tk-msg-head">
                <b>{m.mine ? "אני" : m.author ?? GONE}</b>
                <time dateTime={m.at}>{stamp(m.at)}</time>
                <span className="spacer" />
                <button type="button" className="tk-answer" onClick={() => startReply(m)}>השב</button>
              </div>

              {m.replyTo != null && (() => {
                const quoted = byId.get(m.replyTo);

                // ההודעה המקורית נמחקה מהמסד, או שייכת לאיש צוות שהוסר
                if (quoted === undefined) return null;

                return (
                  <button type="button" className="tk-quote" onClick={() => jumpTo(quoted.id)}>
                    <b>{quoted.mine ? "אני" : quoted.author ?? GONE}</b>
                    <span dir="auto">{snippet(quoted)}</span>
                  </button>
                );
              })()}

              {m.body !== "" && <p className="tk-body" dir="auto">{m.body}</p>}

              {m.attachments.length > 0 && (
                <div className="tk-shots">
                  {m.attachments.map((a) => (
                    <a key={a.id} href={`${BASE}/attachments/${a.id}`} target="_blank" rel="noreferrer">
                      <img src={`${BASE}/attachments/${a.id}`} alt="צילום מסך. לחיצה פותחת בגודל מלא." loading="lazy" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ),
        )}

        <div ref={end} />
      </div>

      {error !== null && <p className="error">{error}</p>}
      {note !== null && <p className="warn-note">{note}</p>}

      <div className="tk-reply">
        {!open && (
          <p className="muted small" style={{ margin: "0 0 8px" }}>
            הפנייה סגורה. הודעה חדשה תפתח אותה מחדש.
          </p>
        )}

        {replyTo !== null && (
          <div className="tk-replying">
            <span>
              <b>תשובה ל{replyTo.mine ? "הודעה שלי" : replyTo.author ?? GONE}:</b>{" "}
              <span dir="auto">{snippet(replyTo)}</span>
            </span>
            <button type="button" className="ghost" aria-label="בטל את התשובה להודעה" onClick={() => setReplyTo(null)}>
              ×
            </button>
          </div>
        )}

        <ComposerBox
          composer={composer}
          label="הודעה"
          placeholder={replyTo !== null ? "כתוב תשובה…" : "כתוב הודעה, שאלה או תשובה…"}
          rows={3}
          disabled={busy}
          onSubmit={() => void send()}
        />

        <div className="tk-actions">
          <button className="primary" disabled={busy} onClick={() => void send()}>
            {busy ? "שולח…" : "שלח"}
          </button>
          <span className="muted small">Ctrl+Enter שולח.</span>
        </div>
      </div>
    </>
  );
}
