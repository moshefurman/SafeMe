-- ============================================================================
--  FilterPlus · 0059 · מחיקת יומני אבחון שתוקפם פג
--
--  מדיניות הפרטיות והמסך בפורטל אומרים שיומן אבחון נמחק אוטומטית
--  אחרי שבועיים. העמודה expires_at קיימת מאז 0029, ושום דבר לא מחק:
--  היומנים נשארו במסד לצמיתות.
--
--  0030 לא נתנה לאפליקציה הרשאת DELETE, ובכוונה: אפליקציה שיכולה
--  למחוק ראיות היא אפליקציה שפריצה אליה מוחקת אותן. ההחלטה הזו
--  נשמרת. במקום הרשאת מחיקה, פונקציה שרצה בהרשאות בעל הסכמה ויודעת
--  למחוק דבר אחד בלבד: שורות שהתוקף שלהן כבר עבר. האפליקציה מקבלת
--  רשות להפעיל אותה, ולא רשות למחוק.
-- ============================================================================

CREATE OR REPLACE FUNCTION app.purge_expired_device_logs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM device_logs WHERE expires_at < now();

  GET DIAGNOSTICS removed = ROW_COUNT;

  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION app.purge_expired_device_logs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_expired_device_logs() TO safeme_app;
