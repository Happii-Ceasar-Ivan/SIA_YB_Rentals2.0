"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { formatManilaTime } from "@/components/booking/payment-outcome";
import { clearDeletionReceipt, readDeletionReceipt } from "./deletion-receipt";
import "./account.css";

export function DeletedScreen() {
  const heading = useRef<HTMLHeadingElement>(null);
  const receipt = readDeletionReceipt();
  const full = receipt && receipt !== "already" ? receipt : null;
  useEffect(() => heading.current?.focus(), []);
  const when = full ? formatManilaTime(full.requested_at) : null;
  return (
    <section className="ac-page">
      <header className="ac-header">
        <h1 ref={heading} tabIndex={-1}>
          Your account is deleted
        </h1>
      </header>
      <div className="ac-profile">
        {full ? (
          <>
            <p>
              We received your request
              {when ? ` on ${when}` : ""} and you are signed out.
            </p>
            <section aria-labelledby="ac-del-deleted">
              <h2 id="ac-del-deleted">What we deleted</h2>
              <ul className="ac-plain-list">
                {full.deleted.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="ac-del-next">
              <h2 id="ac-del-next">What happens next</h2>
              <ul className="ac-plain-list">
                {full.anonymised.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="ac-del-kept">
              <h2 id="ac-del-kept">What we keep, and why</h2>
              <ul className="ac-plain-list">
                {full.kept.map((k) => (
                  <li
                    key={k.item}
                  >{`${k.item}: ${k.reason}, kept ${k.until}`}</li>
                ))}
              </ul>
            </section>
          </>
        ) : (
          <p>
            If you just deleted your account, it is done and you are signed out.
            You can sign up again with the same email.
          </p>
        )}
        <p>
          <Link
            className="ac-primary"
            href="/"
            onClick={() => clearDeletionReceipt()}
          >
            Go to the home page
          </Link>{" "}
          <Link className="ac-secondary" href="/privacy">
            Privacy notice
          </Link>
        </p>
      </div>
    </section>
  );
}
