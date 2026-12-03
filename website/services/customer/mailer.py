"""Plain SMTP sender. In dev the target is Mailpit (D-09); nothing leaves the machine.
The message body may contain a reset link: it is sent, never logged."""
import asyncio
import os
import smtplib
from email.message import EmailMessage


def _send(to: str, subject: str, body: str) -> None:
    msg = EmailMessage()
    msg["From"] = os.environ.get("MAIL_FROM", "no-reply@ybrental.example")
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    with smtplib.SMTP(os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT", "25")), timeout=10) as s:
        s.send_message(msg)


async def send(to: str, subject: str, body: str) -> None:
    await asyncio.to_thread(_send, to, subject, body)
