import type { BillingInfo, TrialInfo } from "../types";

/**
 * רצועת מצב המנוי.
 *
 * מוצגת רק כשיש מה לומר. הצבע מתחזק ככל שמתקרב הסוף, כדי שהתזכורת
 * לא תיראה זהה ביום הראשון וביום האחרון.
 *
 * מהרגע שהמנוי נגמר הרצועה אומרת שלושה דברים, כי כל אחד מהם משנה
 * מה הלקוח יכול לעשות: החשבון בקריאה בלבד, המחשבים נחסמים או
 * עומדים להיחסם, וקוד הסרה נשאר זמין. עד כאן נכתב כאן "ההגנה על
 * המחשבים ממשיכה לפעול", וזה כבר אינו מה שקורה.
 */
export function TrialBanner({
  trial,
  billing,
}: {
  trial: TrialInfo;
  billing: BillingInfo | null;
}) {
  if (trial.phase === "paid") return null;

  const over = trial.phase === "trial_expired" || trial.phase === "canceled";

  const tone = over
    ? { border: "var(--bad)", text: "var(--bad-ink)", bg: "rgba(206,56,46,0.12)" }
    : trial.phase === "trial_ending" || trial.phase === "grace"
      ? { border: "var(--low)", text: "var(--low-ink)", bg: "rgba(214,142,12,0.12)" }
      : { border: "var(--accent)", text: "var(--accent-ink)", bg: "var(--accent-soft)" };

  const blockDate = billing?.blockAt
    ? new Date(billing.blockAt).toLocaleDateString("he-IL")
    : null;

  // מה שיקרה, או קרה, למחשבים. ריק כשאין מה להוסיף על הכותרת.
  let consequence: string | null = null;

  if (over) {
    consequence = billing?.blocked
      ? "החשבון בקריאה בלבד, והגלישה במחשבים חסומה. קוד הסרה אפשר להנפיק בהגדרות."
      : "החשבון בקריאה בלבד. קוד הסרה אפשר להנפיק בהגדרות.";
  } else if (billing?.blocksComputers && trial.needsAttention && blockDate !== null) {
    consequence = `בלי חידוש, ב-${blockDate} הגלישה במחשבים תיחסם לגמרי והחשבון יעבור לקריאה בלבד.`;
  }

  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
        background: tone.bg,
        border: `1px solid color-mix(in srgb, ${tone.border} 40%, transparent)`,
        borderRadius: 10,
        padding: "11px 16px",
        marginBottom: 22,
        fontSize: 13.5,
        color: tone.text,
      }}
    >
      <span style={{ fontWeight: 500 }}>{trial.headline}</span>

      {!over && trial.endsAt && (
        <span style={{ color: "var(--muted)" }}>
          עד {new Date(trial.endsAt).toLocaleDateString("he-IL")}
        </span>
      )}

      {consequence !== null && (
        <span style={{ color: "var(--ink-2)", flexBasis: "100%" }}>{consequence}</span>
      )}
    </div>
  );
}
