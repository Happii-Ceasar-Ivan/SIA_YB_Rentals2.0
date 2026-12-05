import type { Metadata } from "next";
import Link from "next/link";
import { FAQ_GROUPS, faqTexts } from "@/components/policy/faq-data";
import { FaqBrowser } from "@/components/policy/FaqBrowser";
import { PolicyHead } from "@/components/policy/PolicyHead";
import "@/components/policy/policy.css";

export const metadata: Metadata = {
  title: "Questions and answers",
  description:
    "Answers about booking, payment, pickup and return, and your data at YB Rental.",
};

export default function FaqPage() {
  return (
    <div className="policy-page faq-page policy-wrap policy-end">
      <PolicyHead
        title="Questions and answers"
        lead="Short answers about booking, paying, picking up and returning a car, and your data."
      />
      <FaqBrowser groups={FAQ_GROUPS} texts={faqTexts(FAQ_GROUPS)} />
      <aside className="faq-more on-dark bolted" aria-labelledby="more-h">
        <h2 id="more-h">Still have a question?</h2>
        <p>Branch details are on the branches page.</p>
        <Link href="/branches" className="faq-more-link">
          See the branches
        </Link>
      </aside>
    </div>
  );
}
