import { FaqList } from "../components/FaqList";
import { FAQ } from "../data/faq";

/** שאלות ותשובות באזור האישי: הרשימה המלאה, לפי נושא. */
export function Faq(): JSX.Element {
  return (
    <div className="panel faq-screen">
      <div className="panel-head">
        <h2>שאלות ותשובות</h2>
      </div>

      <div className="panel-body">
        {FAQ.map((category) => (
          <section key={category.key} aria-labelledby={`faq-h-${category.key}`}>
            <h3 id={`faq-h-${category.key}`}>{category.label}</h3>

            <FaqList items={category.items} idPrefix={`faq-${category.key}`} />
          </section>
        ))}
      </div>
    </div>
  );
}
