"""Vision calls to any OpenAI-compatible chat endpoint: the AI box first, OpenRouter if it fails.
Same request shape as web/src/lib/llm.ts. Tests pass a fake with the same `ask` method."""

import base64
import json
import logging
import re
from dataclasses import dataclass, field
from typing import Protocol

import httpx

log = logging.getLogger("pipeline")


class ModelError(Exception):
    pass


@dataclass(frozen=True)
class Endpoint:
    name: str  # "AI box" or "OpenRouter"
    base_url: str  # ends in /v1
    model: str
    api_key: str | None = None
    timeout: float = 180
    # Without a cap, OpenRouter reserves the model's whole output limit (65,536 for Gemini Flash) against
    # your balance and answers 402 when the balance can't cover it.
    max_tokens: int = 8192
    extra: dict = field(default_factory=dict)
    headers: dict = field(default_factory=dict)


class Vision(Protocol):
    def ask(self, prompt: dict, images: list[bytes], labels: list[str] | None = None) -> dict: ...


def parse_json_reply(content: str):
    """The reply as JSON: tolerates ```json fences, a reasoning model's <think> block and a sentence before the object."""
    text = re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.S)
    if fenced:
        text = fenced.group(1)
    if not text.startswith(("{", "[")):
        start, end = text.find("{"), text.rfind("}")
        if 0 <= start < end:
            text = text[start : end + 1]
    try:
        return json.loads(text)
    except json.JSONDecodeError as err:
        raise ModelError(f"the model's reply wasn't JSON: {content[:200]}") from err


def messages(prompt: dict, images: list[bytes], labels: list[str] | None) -> list[dict]:
    parts: list[dict] = [{"type": "text", "text": prompt["user"]}]
    for i, img in enumerate(images):
        if labels:
            parts.append({"type": "text", "text": labels[i]})
        parts.append({"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(img).decode()}})
    return [{"role": "system", "content": prompt["system"]}, {"role": "user", "content": parts if images else prompt["user"]}]


# Models that refuse a temperature (newer Claude models on OpenRouter list none, so with require_parameters
# OpenRouter answers 404 "No endpoints found"). Learnt on the first refusal.
NO_TEMPERATURE: set[tuple[str, str]] = set()


def call_endpoint(e: Endpoint, prompt: dict, images: list[bytes], labels: list[str] | None, http: httpx.Client) -> dict:
    with_temperature = (e.base_url, e.model) not in NO_TEMPERATURE
    body = {
        "model": e.model,
        "messages": messages(prompt, images, labels),
        **({"temperature": prompt["temperature"]} if with_temperature else {}),
        "max_tokens": e.max_tokens,
        "response_format": {"type": "json_schema", "json_schema": {"name": "reply", "schema": prompt["schema"]}},
        **e.extra,
    }
    headers = {**({"Authorization": f"Bearer {e.api_key}"} if e.api_key else {}), **e.headers}
    try:
        res = http.post(f"{e.base_url.rstrip('/')}/chat/completions", json=body, headers=headers, timeout=e.timeout)
    except httpx.HTTPError as err:
        raise ModelError(f"{e.name} didn't answer: {err}") from err
    if res.status_code == 404 and with_temperature and "no endpoints found" in res.text.lower():
        NO_TEMPERATURE.add((e.base_url, e.model))
        return call_endpoint(e, prompt, images, labels, http)
    if res.status_code >= 400:
        raise ModelError(f"{e.name} returned {res.status_code}: {res.text[:300]}")
    choice = (res.json().get("choices") or [{}])[0]
    content = (choice.get("message") or {}).get("content")
    if not content:
        raise ModelError(f"{e.name} returned no content")
    return parse_json_reply(content)


class Llm:
    """Tries each endpoint in order; `last` names the one that answered."""

    def __init__(self, endpoints: list[Endpoint], http: httpx.Client | None = None):
        if not endpoints:
            raise ModelError("no model is set up: LLM_BASE_URL (the AI box) or OPENROUTER_API_KEY")
        self.endpoints = endpoints
        self.http = http or httpx.Client()
        self.last: str | None = None

    def ask(self, prompt: dict, images: list[bytes], labels: list[str] | None = None) -> dict:
        errors = []
        for e in self.endpoints:
            try:
                out = call_endpoint(e, prompt, images, labels, self.http)
                self.last = f"{e.name} ({e.model})"
                return out
            except ModelError as err:
                errors.append(str(err))
                if e is not self.endpoints[-1]:
                    log.warning("%s; trying the next model", err)
        raise ModelError(" · ".join(errors))
