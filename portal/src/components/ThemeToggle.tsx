import { chooseTheme, useTheme } from "../theme";

/**
 * כפתור המעבר בין תצוגה כהה לבהירה, בסרגל העליון.
 *
 * האייקון מראה לאן הלחיצה מובילה ולא איפה נמצאים: שמש בתצוגה הכהה,
 * ירח בבהירה. אותה בחירה נמצאת גם בתפריט הנגישות, שמופיע בכל מסך,
 * כולל אלה שאין בהם סרגל.
 */
export function ThemeToggle(): JSX.Element {
  const theme = useTheme();
  const next = theme === "light" ? "dark" : "light";
  const label = next === "light" ? "מעבר לתצוגה בהירה" : "מעבר לתצוגה כהה";

  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={label}
      title={label}
      onClick={() => chooseTheme(next)}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {next === "light" ? (
          <>
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
          </>
        ) : (
          <path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2Z" />
        )}
      </svg>
    </button>
  );
}
