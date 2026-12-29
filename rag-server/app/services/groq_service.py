"""A second AI provider, for when the whole Gemini free tier is busy.

Every student shares one Gemini key, so when that key's quota is gone or the
models are overloaded, every model in the fallback list fails at once and a
doubt goes unanswered, a test cannot be built and a mistake goes undiagnosed.
Groq is an OpenAI-compatible provider with its own quota and its own models, so
it can answer the same prompt with the same JSON contract.

Text only, on purpose: a Groq chat model cannot read an image attachment, so an
image doubt keeps the existing behaviour (retrieved passages, or an honest
error) rather than being answered from a description of the image nobody wrote.
"""
import json
import logging
from typing import List, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_TIMEOUT_SECONDS = 40.0


class GroqServiceError(RuntimeError):
    def __init__(self, code: str, public_message: str):
        super().__init__(public_message)
        self.code = code
        self.public_message = public_message


class GroqService:
    """Small client for the one Groq call this service makes: a JSON answer."""

    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key if api_key is not None else settings.GROQ_API_KEY
        self.model = model or settings.GROQ_MODEL

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _models_to_try(self) -> List[str]:
        configured = [self.model] + [
            name.strip() for name in (settings.GROQ_FALLBACK_MODELS or "").split(",") if name.strip()
        ]
        return list(dict.fromkeys(name for name in configured if name))

    def complete_json(
        self,
        prompt: str,
        max_tokens: int = 3000,
        temperature: float = 0.3,
        timeout_seconds: Optional[float] = None,
    ) -> str:
        """One JSON answer from the first Groq model that will take the request.

        ``timeout_seconds`` lets a caller that is already inside a request
        budget hand over what is actually left instead of the default 40s.
        """
        request_timeout = timeout_seconds if timeout_seconds and timeout_seconds > 0 else GROQ_TIMEOUT_SECONDS
        if not self.configured:
            raise GroqServiceError(
                "AI_PROVIDER_NOT_CONFIGURED",
                "The backup AI service is not configured.",
            )

        last_error: Optional[str] = None
        for model_name in self._models_to_try():
            try:
                response = httpx.post(
                    GROQ_CHAT_URL,
                    headers={
                        "Authorization": f"Bearer {self.api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_name,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": temperature,
                        "max_tokens": max_tokens,
                        "response_format": {"type": "json_object"},
                    },
                    timeout=request_timeout,
                )
            except Exception as error:  # network, timeout, DNS
                last_error = type(error).__name__
                logger.warning("Groq request failed model=%s error=%s", model_name, last_error)
                continue

            if response.status_code == 429 or response.status_code >= 500:
                last_error = f"status={response.status_code}"
                logger.warning("Groq busy model=%s %s", model_name, last_error)
                continue
            if response.status_code >= 400:
                last_error = f"status={response.status_code}"
                logger.warning("Groq rejected the request model=%s %s", model_name, last_error)
                continue

            try:
                payload = response.json()
                content = payload["choices"][0]["message"]["content"]
            except Exception:
                last_error = "unreadable_response"
                logger.warning("Groq response was not usable model=%s", model_name)
                continue

            if isinstance(content, str) and content.strip():
                logger.info("Groq answered model=%s", model_name)
                return content
            last_error = "empty_response"

        raise GroqServiceError(
            "AI_PROVIDER_UNAVAILABLE",
            "The backup AI service is temporarily unavailable.",
        )
