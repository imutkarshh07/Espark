from pathlib import Path
from typing import List, Dict, Any
import io


class DocumentReadError(RuntimeError):
    """Raised when a stored file cannot be turned into text."""


class PDFDocumentLoader:
    """
    Extracts text content page-by-page from PDF files and splits plain text or
    markdown into page-sized blocks. Raises DocumentReadError instead of
    returning empty text, so a scanned or corrupt file never gets indexed as a
    placeholder.
    """

    SUPPORTED_EXTENSIONS = (".pdf", ".txt", ".md", ".markdown")

    def load_pdf(self, pdf_path_or_bytes) -> List[Dict[str, Any]]:
        try:
            import pypdf as pdf_lib
        except ImportError as exc:  # pragma: no cover - dependency is pinned
            raise DocumentReadError(
                "pypdf is not installed; run 'pip install -r requirements.txt'."
            ) from exc

        pages: List[Dict[str, Any]] = []
        try:
            if isinstance(pdf_path_or_bytes, (str, Path)):
                reader = pdf_lib.PdfReader(str(pdf_path_or_bytes))
            elif isinstance(pdf_path_or_bytes, bytes):
                reader = pdf_lib.PdfReader(io.BytesIO(pdf_path_or_bytes))
            else:
                reader = pdf_lib.PdfReader(pdf_path_or_bytes)

            for i, page in enumerate(reader.pages):
                try:
                    extracted = page.extract_text() or ""
                except Exception as page_err:
                    raise DocumentReadError(
                        f"Could not read page {i + 1} of the PDF: {page_err}"
                    ) from page_err
                pages.append({
                    "page": i + 1,
                    "text": extracted.strip(),
                })
        except DocumentReadError:
            raise
        except Exception as e:
            raise DocumentReadError(f"Could not open the PDF: {e}") from e

        return pages

    def load_text(self, text_content: str, max_chars_per_page: int = 1500) -> List[Dict[str, Any]]:
        """Splits raw text into page-sized blocks for consistent chunking."""
        if not text_content:
            return []

        pages = []
        paragraphs = text_content.split("\n\n")
        current_page = []
        current_len = 0
        page_num = 1

        for p in paragraphs:
            clean = p.strip()
            if not clean:
                continue
            if current_len + len(clean) > max_chars_per_page and current_page:
                pages.append({"page": page_num, "text": "\n\n".join(current_page)})
                page_num += 1
                current_page = [clean]
                current_len = len(clean)
            else:
                current_page.append(clean)
                current_len += len(clean)

        if current_page:
            pages.append({"page": page_num, "text": "\n\n".join(current_page)})

        return pages

    def extract_pages(
        self,
        data: bytes,
        file_name: str = "",
        mime_type: str = "",
    ) -> List[Dict[str, Any]]:
        """Extract text pages from stored bytes, dispatching on extension/mime."""
        if not data:
            raise DocumentReadError("The stored file is empty.")

        name = (file_name or "").lower()
        mime = (mime_type or "").lower()

        if name.endswith(".pdf") or mime == "application/pdf":
            pages = self.load_pdf(data)
        elif name.endswith((".txt", ".md", ".markdown")) or mime.startswith("text/"):
            text = data.decode("utf-8", errors="replace")
            pages = self.load_text(text)
        else:
            raise DocumentReadError(
                "Unsupported document type. Upload a PDF, TXT or Markdown file "
                f"(got '{file_name or mime or 'unknown'}')."
            )

        total_chars = sum(len(p.get("text") or "") for p in pages)
        if total_chars == 0:
            raise DocumentReadError(
                "No text could be extracted from this file. It may be a scanned "
                "image PDF; run OCR on it first, then upload the text PDF."
            )
        return pages
