# מנוע זיהוי צניעות בתמונות (תקן מחמיר)

## התקנה
    pip install -r requirements.txt
בהרצה הראשונה יורדים אוטומטית YOLOv8n (6MB) ו-CLIP ViT-B-32 (כ-600MB).

## שימוש
    python modesty.py check photo.jpg
    python modesty.py scan ./photos --csv results.csv
    python modesty.py bench ./photos

התוצאה: pass / review / block, עם הסיבות והציון לכל אדם בתמונה.

בקוד:
    from engine import ModestyEngine
    eng = ModestyEngine()
    r = eng.check("photo.jpg")   # r.verdict, r.reasons, r.persons

## איך זה עובד (מהזול ליקר)
0. pHash: תמונה שכבר נבדקה חוזרת מהמטמון (~8ms)
1. NudeNet על כל התמונה: עירום = חסימה מיידית
2. YOLOv8n: אין אנשים = עוברת
3. CLIP על כל אדם בנפרד: זיהוי אישה/גבר ובדיקת הקטגוריות ב-config.yaml

## התאמה לתקן שלך
- config.yaml: הפעלה וכיבוי של קטגוריות, block/review, ספים, ותיאורים באנגלית שאפשר לחדד.
- block_any_woman.enabled: true חוסם כל תמונה שיש בה אישה או ילדה.
- אימון מותאם (מומלץ מאוד): שמים תמונות ב-data/modest ו-data/immodest
  (200–500 בכל תיקייה) ומריצים python train_probe.py data.
  נוצר probe.joblib שהמנוע טוען אוטומטית, והסקריפט מדפיס סף מומלץ.

## מגבלות
- כיסוי ראש לאישה נשואה: אי אפשר לדעת מתמונה מי נשואה, ולכן הבדיקה לא כלולה.
- ציורים ואיורים מזוהים פחות טוב מצילומים.
- הספים הם נקודת פתיחה בלבד, וצריך לכייל אותם על התמונות שלך.
