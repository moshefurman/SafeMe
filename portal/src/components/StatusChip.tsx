import { STATUS_LABEL, type SecurityStatus } from "../types";

/**
 * שבב מצב. הצבע נושא את המידע, הטקסט מאשר אותו.
 *
 * הצבעים ב-styles.css ‏(.chip.st-*) ולא כאן: הטקסט של השבב צריך גוון
 * אחר בתצוגה הבהירה, ורק CSS יודע באיזו תצוגה הוא רץ.
 */
export function StatusChip({ status }: { status: SecurityStatus | null }) {
  const value: SecurityStatus = status ?? "unknown";

  return (
    <span className={`chip st-${value}`}>
      <span className="dot" />
      {STATUS_LABEL[value]}
    </span>
  );
}
