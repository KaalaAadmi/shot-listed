"""The OpenAI-compatible client and the fallback, with a fake transport."""

import json

import httpx
import pytest

from pipeline.models import Endpoint, Llm, ModelError, parse_json_reply

PROMPT = {"system": "sys", "user": "look", "schema": {"type": "object"}, "temperature": 0.1}
BOX = Endpoint("AI box", "http://ai-box:8080/v1", "qwen3-vl")
CLOUD = Endpoint("OpenRouter", "https://openrouter.ai/api/v1", "google/gemini", "sk-or", extra={"provider": {"require_parameters": True}})


def reply(content: str, status: int = 200) -> httpx.Response:
    return httpx.Response(status, json={"choices": [{"message": {"content": content}}]})


def test_parse_json_reply_tolerates_fences_and_thinking():
    assert parse_json_reply('```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_json_reply('<think>{"x": 0}</think>{"a": 1}') == {"a": 1}
    assert parse_json_reply('Sure: {"a": {"b": 2}}') == {"a": {"b": 2}}
    with pytest.raises(ModelError):
        parse_json_reply("no")


def test_sends_labelled_frames_and_the_schema():
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["url"], seen["body"], seen["auth"] = str(req.url), json.loads(req.content), req.headers.get("authorization")
        return reply('{"ok": true}')

    llm = Llm([CLOUD], httpx.Client(transport=httpx.MockTransport(handler)))
    assert llm.ask(PROMPT, [b"\xff\xd8jpeg"], ["Frame at 0.8 s:"]) == {"ok": True}
    assert seen["url"] == "https://openrouter.ai/api/v1/chat/completions"
    assert seen["auth"] == "Bearer sk-or"
    body = seen["body"]
    assert body["response_format"]["json_schema"]["schema"] == {"type": "object"}
    assert body["provider"] == {"require_parameters": True}
    assert body["max_tokens"] == 8192
    parts = body["messages"][1]["content"]
    assert [p["type"] for p in parts] == ["text", "text", "image_url"]
    assert parts[1]["text"] == "Frame at 0.8 s:"
    assert parts[2]["image_url"]["url"].startswith("data:image/jpeg;base64,")


def test_falls_back_when_the_box_is_down():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "ai-box":
            raise httpx.ConnectError("refused")
        return reply('{"from": "cloud"}')

    llm = Llm([BOX, CLOUD], httpx.Client(transport=httpx.MockTransport(handler)))
    assert llm.ask(PROMPT, []) == {"from": "cloud"}
    assert llm.last == "OpenRouter (google/gemini)"


def test_all_failing_reports_each():
    llm = Llm([BOX, CLOUD], httpx.Client(transport=httpx.MockTransport(lambda r: reply("x", 500))))
    with pytest.raises(ModelError, match="AI box returned 500.*OpenRouter returned 500"):
        llm.ask(PROMPT, [])


def test_retries_without_temperature_when_no_endpoint_takes_it():
    sent = []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        sent.append("temperature" in body)
        if "temperature" in body:
            return httpx.Response(404, json={"error": {"message": "No endpoints found that can handle the requested parameters."}})
        return reply('{"ok": 1}')

    llm = Llm([Endpoint("OpenRouter", "https://openrouter.ai/api/v1", "anthropic/claude-sonnet-5.5", "k")], httpx.Client(transport=httpx.MockTransport(handler)))
    assert llm.ask(PROMPT, []) == {"ok": 1}
    assert llm.ask(PROMPT, []) == {"ok": 1}
    assert sent == [True, False, False]
