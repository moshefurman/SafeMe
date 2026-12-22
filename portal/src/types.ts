/*
 * "whitelist": המחשב גולש רק לאתרים שאושרו. מצב מוגן בפני עצמו —
 * לא "מסונן על ידי ספק" ולא "אינו מסונן" — ולכן ערך, צבע ותווית משלו.
 */
export type SecurityStatus =
  | "unknown" | "safe" | "low_filter" | "unfiltered" | "blocked" | "whitelist";

export type UserRole = "platform_admin" | "support_operator" | "tenant_owner" | "tenant_member";

export type TrialPhase =
  | "trial_active"
  | "trial_ending"
  | "grace"
  | "trial_expired"
  | "paid"
  | "canceled";

export interface TrialInfo {
  phase: TrialPhase;
  daysLeft: number;
  endsAt: string | null;
  headline: string;
  needsAttention: boolean;
}

export interface Me {
  /**
   * אסימון CSRF חדש, כשהשרת ראה שאין לנו תקף.
   *
   * קורה בלשונית שנסגרה ונפתחה: sessionStorage נמחק והעוגייה שרדה.
   */
  csrfToken?: string;
  userId: string;
  email: string;
  role: UserRole;
  tenantId: string | null;
  tenantName: string | null;
  /** תחומי פורטל הניהול שמותרים לאיש צוות. לקוח אינו מקבל את השדה. */
  permissions?: string[];
  displayName: string | null;
  mfaEnrolled: boolean;
  mfaVerifiedAt: string | null;
  trial: TrialInfo | null;

  /** התצוגה שהמשתמש בחר (כהה או בהירה). null כשעוד לא בחר, ובשרת שעוד לא שולח זאת. */
  theme?: "dark" | "light" | null;

  /** מה קורה כשהמנוי נגמר. null למשתמש פלטפורמה, ובשרת שעוד לא שולח זאת. */
  billing?: BillingInfo | null;
}

export interface BillingInfo {
  /** החשבון בקריאה בלבד: המנוי והחסד נגמרו. */
  readOnly: boolean;
  /** המחשבים חסומים לגלישה. */
  blocked: boolean;
  /** האם סוף המנוי חוסם מחשבים בכלל. כבוי עד שהמתג בשרת מודלק. */
  blocksComputers: boolean;
  blockAt: string | null;
  daysToBlock: number | null;
}

export interface GroupRow {
  id: string;
  name: string;
  memberCount: number;
  createdAt: string;
}

export interface GroupMember {
  id: string;
  displayName: string | null;
  machineName: string | null;
  lastStatus: string;
}

export interface GroupDetail extends GroupRow {
  members: GroupMember[];
}

export interface DeviceRow {
  id: string;
  hwid: string;
  display_name: string | null;
  machine_name: string | null;
  install_profile: string;
  enforcement_mode: string;
  status: string;
  enrolled_at: string;
  tenant_id: string;
  tenant_name: string;
  group_id: string | null;
  group_name: string | null;
  last_seen_at: string | null;
  agent_version: string | null;
  os_version: string | null;
  last_status: SecurityStatus | null;
  last_score: number | null;
  detected_provider: string | null;
  wifi_ssid: string | null;
  lockout_active: boolean | null;
  lockout_until: string | null;
  /** הרשת שהמחשב מחובר אליה, כשהיא ממתינה לאישור. רק במסך המחשב. */
  pending_network?: { id: string; ssid: string | null } | null;
  health: string | null;
  policy_version: number | null;
  wfp_filter_count: number | null;
  open_events: string;

  /** הרצפה החתומה שהמחשב נושא. מתעדכנת רק אחרי שהסוכן דיווח שהחיל היתר. */
  policy_floor: {
    mode?: "monitor" | "warn" | "enforce";
    onRedAction?: "none" | "warn" | "lockout";
    minScoreForGreen?: number;
    minScoreForYellow?: number;
    requireProvider?: string[];
  } | null;
}

export interface Summary {
  total: number;
  safe: number;
  lowFilter: number;
  unfiltered: number;
  blocked: number;
  /** מחשבים במצב רשימה לבנה. שרת ישן אינו שולח את השדה. */
  whitelist?: number;
  offline: number;
}

/** התראה פתוחה, כפי שהשרת מחזיר ב-/alerts. */
export interface AlertRow {
  id: string;
  kind: string;
  state: string;
  first_seen_at: string;
  device_id?: string;
  display_name: string | null;
  machine_name?: string | null;
}

export const ALERT_LABEL: Record<string, { label: string; bad: boolean }> = {
  "device.silent": { label: "הפסיק לדווח", bad: true },
  "device.unfiltered": { label: "מחובר בלי סינון", bad: true },
  "device.tamper": { label: "חשד לחבלה", bad: true },
  "device.lockout": { label: "הגלישה חסומה", bad: false },
  "device.uninstalled": { label: "התוכנה הוסרה", bad: true },
};

export interface TimelineEntry {
  kind: "event" | "heartbeat" | "command";
  id: string;
  name: string;
  severity?: string;
  detail?: string | null;
  reason?: string | null;
  score?: number | null;
  at: string;
}

export interface Timeline {
  events: TimelineEntry[];
  heartbeats: TimelineEntry[];
  commands: TimelineEntry[];
}

export const STATUS_LABEL: Record<SecurityStatus, string> = {
  safe: "מוגן",
  low_filter: "סינון חלקי",
  unfiltered: "אינו מסונן",
  blocked: "חסום",
  whitelist: "רשימה לבנה",
  unknown: "לא ידוע",
};

export const ROLE_LABEL: Record<UserRole, string> = {
  platform_admin: "מנהל מערכת",
  support_operator: "מוקד תמיכה",
  tenant_owner: "בעל חשבון",
  tenant_member: "צופה",
};

export const MODE_LABEL: Record<string, string> = {
  monitor: "ניטור בלבד",
  warn: "התראה בלבד",
  enforce: "אכיפה מלאה",
};

export const HEALTH_LABEL: Record<string, string> = {
  healthy: "תקין",
  late: "מאחר",
  missing: "לא מדווח",
  offline: "מנותק",
  tampered: "חשד לחבלה",
};

/** ניסוח יחסי בעברית, למשל "לפני 4 דקות". */
export function relativeTime(iso: string | null): string {
  if (!iso) return "מעולם לא";

  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);

  if (seconds < 60) return "עכשיו";
  if (seconds < 3600) return `לפני ${Math.floor(seconds / 60)} דקות`;
  if (seconds < 86_400) return `לפני ${Math.floor(seconds / 3600)} שעות`;

  return `לפני ${Math.floor(seconds / 86_400)} ימים`;
}

export type NetworkApproval = "pending" | "approved" | "blocked";
export type NetworkPolicy = "strict" | "balanced" | "lenient";
export type HotspotConfidence = "none" | "possible" | "likely" | "certain";

export interface NetworkRow {
  id: string;
  ssid: string | null;
  gateway_ip: string | null;
  approval: NetworkApproval;
  detected_provider: string | null;
  hotspot_confidence: HotspotConfidence;
  hotspot_reasons: string[];
  first_seen_at: string;
  last_seen_at: string;
  note: string | null;
  session_count: string;
  total_seconds: string;

  /*
   * למי ההכרעה שייכת.
   *
   * null = לכל החשבון, וזו ברירת המחדל וההתנהגות ההיסטורית.
   * מזהה = למחשב הזה בלבד, והיא גוברת עליו על ההכרעה הכללית.
   *
   * בלי ההבחנה במסך, ההורה רואה את אותה רשת פעמיים ואינו יודע מה
   * גובר — וזו בדיוק ההפתעה שהמנגנון אמור למנוע.
   */
  device_id: string | null;
  device_name: string | null;
  device_machine: string | null;
}

export interface NetworksResponse {
  networks: NetworkRow[];
  policy: NetworkPolicy;
}

export interface NetworkSessionRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  outcome: string;
  ssid: string | null;
  approval: NetworkApproval;
  hotspot_confidence: HotspotConfidence;

  /** ספק הסינון שזוהה בחיבור. null = לא ידוע, ולא "לא היה סינון". */
  filter_provider?: string | null;

  /** רמת הסינון כפי שהספק מדווח: שם דרגה או מספר. null = לא דווחה. */
  filter_level?: string | null;
}

/** שמות הספקים לתצוגה. מזהה שאינו כאן מוצג כפי שהוא. */
export const PROVIDER_LABEL: Record<string, string> = {
  netfree: "נטפרי",
  rimon: "רימון",
  etrog: "אתרוג",
  nativ: "נתיב",
};

export type EgressMode = "ispLevel" | "proxyEndpoint";

export interface EgressRule {
  enabled: boolean;
  mode: EgressMode;
  providerCidrs: string[];
  webPorts: number[];
  resolvers: string[];
  allowQuic: boolean;
  blockedPorts: { port: number; protocol: string; label: string }[];
  blockedCidrs: string[];
  blockedProcessNames: string[];
  blockInbound: boolean;
}

export interface BrowserRule {
  youtubeAudioOnly: boolean;
  youtubeHideThumbnails: boolean;
  youtubeAllowedChannels: string[];
  aiSafeMode: boolean;
  aiBlockedKeywords: string[];
}

export interface EgressResponse {
  rule: EgressRule;
  browser: BrowserRule;
  version: number | null;
  description?: string;
}

export type BlockRuleKind = "ssid" | "gateway" | "category";

export interface BlockRuleRow {
  id: string;
  kind: BlockRuleKind;
  pattern: string;
  note: string | null;
  enabled: boolean;
  hit_count: number;
  last_hit_at: string | null;
  created_at: string;
}

export interface BlockRulesResponse {
  rules: BlockRuleRow[];
  categories: Record<string, string>;
}
