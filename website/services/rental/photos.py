"""Rental condition photos in a private MinIO bucket (FR-RENT-001/002, FR-DMG-001; RA 10173).

Same model as the licence uploads (customer/uploads.py): the desk's browser posts straight to
MinIO with a presigned POST policy (exact key, exact Content-Type, 1..5 MB); the server then
checks the stored object (size + image magic number) before a rental row may point at it.
Keys are `rentals/<rental_id>/<32 hex>.<ext>`, so a key can only ever belong to one rental.
The bucket is never public; staff look at photos through short-lived presigned GET links.
The SDK is synchronous, so every call runs in asyncio.to_thread. Nothing here logs keys'
contents, credentials or signed URLs.
"""
import asyncio
import os
import re
import uuid
from datetime import datetime, timedelta, timezone

from minio import Minio
from minio.datatypes import PostPolicy
from minio.error import S3Error

MAX_BYTES = 5 * 1024 * 1024
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp"}
UPLOAD_TTL_S = 300
VIEW_TTL_S = 300
_EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
_REGION = "us-east-1"
_state: dict = {}


def key_pattern(rental_id: str) -> re.Pattern:
    return re.compile(rf"rentals/{re.escape(rental_id)}/[0-9a-f]{{32}}\.(jpg|png|webp)")


def _setup_sync() -> None:
    bucket = os.environ["MINIO_BUCKET"]
    access, secret = os.environ["MINIO_ACCESS_KEY"], os.environ["MINIO_SECRET_KEY"]
    internal = Minio(os.environ["MINIO_ENDPOINT"], access_key=access, secret_key=secret,
                     secure=False, region=_REGION)
    public_host = os.environ["MINIO_PUBLIC_ENDPOINT"]
    public = Minio(public_host, access_key=access, secret_key=secret, secure=False, region=_REGION)
    if not internal.bucket_exists(bucket):
        internal.make_bucket(bucket)
    try:  # a bucket policy is the only way to make it public: remove any
        internal.get_bucket_policy(bucket)
        internal.delete_bucket_policy(bucket)
    except S3Error as e:
        if e.code != "NoSuchBucketPolicy":
            raise
    _state.update(internal=internal, public=public, bucket=bucket, public_host=public_host)


async def init() -> None:
    last: Exception | None = None
    for attempt in range(8):
        try:
            await asyncio.to_thread(_setup_sync)
            return
        except Exception as e:      # MinIO may still be starting
            last = e
            await asyncio.sleep(min(1 + attempt, 5))
    raise RuntimeError("could not initialise the rental photo bucket") from last


def _presign_upload_sync(rental_id: str, content_type: str) -> dict:
    bucket = _state["bucket"]
    key = f"rentals/{rental_id}/{uuid.uuid4().hex}.{_EXT[content_type]}"
    policy = PostPolicy(bucket, datetime.now(timezone.utc) + timedelta(seconds=UPLOAD_TTL_S))
    policy.add_equals_condition("key", key)
    policy.add_equals_condition("Content-Type", content_type)
    policy.add_content_length_range_condition(1, MAX_BYTES)
    fields = dict(_state["public"].presigned_post_policy(policy))
    fields["key"] = key
    fields["Content-Type"] = content_type
    return {"url": f"http://{_state['public_host']}/{bucket}", "fields": fields, "key": key,
            "expires_in": UPLOAD_TTL_S}


async def presign_upload(rental_id: str, content_type: str) -> dict:
    return await asyncio.to_thread(_presign_upload_sync, rental_id, content_type)


def _magic_ok(ext: str, head: bytes) -> bool:
    if ext == "jpg":
        return head[:3] == b"\xff\xd8\xff"
    if ext == "png":
        return head[:8] == b"\x89PNG\r\n\x1a\n"
    if ext == "webp":
        return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    return False


def _check_object_sync(key: str, rental_id: str) -> bool:
    m = key_pattern(rental_id).fullmatch(key)
    if m is None:
        return False
    client, bucket = _state["internal"], _state["bucket"]
    try:
        stat = client.stat_object(bucket, key)
    except S3Error:
        return False
    try:
        ok = False
        if stat.size is not None and 0 < stat.size <= MAX_BYTES:
            resp = client.get_object(bucket, key, offset=0, length=16)
            try:
                head = resp.read(16)
            finally:
                resp.close()
                resp.release_conn()
            ok = _magic_ok(m.group(1), head)
        if not ok:
            client.remove_object(bucket, key)
        return ok
    except S3Error:
        return False


async def check_object(key: str, rental_id: str) -> bool:
    """True only if the key is under rentals/<rental_id>/, the object exists, is <= MAX_BYTES and
    starts with a JPEG/PNG/WebP signature. A failing object is deleted."""
    return await asyncio.to_thread(_check_object_sync, key, rental_id)


async def presign_view(key: str) -> str:
    return await asyncio.to_thread(
        _state["public"].presigned_get_object, _state["bucket"], key, timedelta(seconds=VIEW_TTL_S))
