//! Book import: TXT, EPUB, FB2 and PDF are reduced to a common shape —
//! a title, an optional author and a list of chapters with plain text.
//!
//! Parsing happens in Rust so the frontend never sees megabytes of markup and
//! the same binary works on every platform without extra JS dependencies.

use std::collections::HashMap;
use std::io::{Cursor, Read};

use quick_xml::events::Event;
use quick_xml::Reader;

#[derive(Debug, Default, Clone)]
pub struct Chapter {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Default)]
pub struct ParsedBook {
    pub title: String,
    pub author: Option<String>,
    pub chapters: Vec<Chapter>,
}

impl ParsedBook {
    fn finish(mut self) -> ParsedBook {
        self.chapters.retain(|chapter| !chapter.body.trim().is_empty());
        if self.chapters.is_empty() {
            self.chapters.push(Chapter {
                title: "Текст".to_string(),
                body: String::new(),
            });
        }
        self
    }
}

/// Decodes bytes into a string, honouring BOMs and detecting legacy encodings
/// (Windows-1251 is still common for Russian TXT/FB2 files).
pub fn decode(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.len() > 1 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() > 1 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (decoded, _, _) = encoding.decode(bytes);
    decoded.into_owned()
}

fn normalize(text: &str) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    let mut blank = 0;
    for line in unified.split('\n') {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
            lines.push(String::new());
        } else {
            blank = 0;
            lines.push(trimmed.to_string());
        }
    }
    lines.join("\n").trim().to_string()
}

fn words(text: &str) -> i64 {
    text.split_whitespace().count() as i64
}

fn looks_like_heading(line: &str) -> bool {
    let trimmed = line.trim().trim_start_matches('#').trim();
    if trimmed.is_empty() || trimmed.len() > 90 {
        return false;
    }
    let lower = trimmed.to_lowercase();
    const PREFIXES: [&str; 12] = [
        "глава", "часть", "книга", "пролог", "эпилог", "chapter", "part", "book", "prologue",
        "epilogue", "act", "акт",
    ];
    for prefix in PREFIXES {
        if lower == prefix {
            return true;
        }
        if let Some(rest) = lower.strip_prefix(prefix) {
            let head = rest.trim_start();
            let next = head.chars().next();
            let separated = head.len() != rest.len() || matches!(next, Some('.') | Some(':'));
            let numbered = next.map(|c| c.is_ascii_digit()).unwrap_or(false)
                || head.starts_with('i')
                || head.starts_with('v')
                || head.starts_with('x');
            if separated || numbered {
                return true;
            }
        }
    }
    line.trim_start().starts_with('#')
}

/// Splits plain text into chapters by headings; long heading-less books are
/// cut into parts so the reader and the engine never get a single wall of text.
fn split_plain(title: &str, text: &str) -> Vec<Chapter> {
    let mut chapters: Vec<Chapter> = Vec::new();
    let mut current = Chapter {
        title: title.to_string(),
        body: String::new(),
    };
    let mut has_heading = false;

    for line in text.split('\n') {
        if looks_like_heading(line) {
            has_heading = true;
            if !current.body.trim().is_empty() {
                chapters.push(current);
            }
            current = Chapter {
                title: line.trim().trim_start_matches('#').trim().to_string(),
                body: String::new(),
            };
            continue;
        }
        current.body.push_str(line);
        current.body.push('\n');
    }
    if !current.body.trim().is_empty() || chapters.is_empty() {
        chapters.push(current);
    }

    if has_heading {
        return chapters;
    }

    // No headings at all: cut by size on paragraph boundaries.
    const TARGET: usize = 12_000;
    let mut parts: Vec<Chapter> = Vec::new();
    let mut buffer = String::new();
    for paragraph in text.split("\n\n") {
        if buffer.len() + paragraph.len() > TARGET && !buffer.trim().is_empty() {
            parts.push(Chapter {
                title: format!("Часть {}", parts.len() + 1),
                body: buffer.trim().to_string(),
            });
            buffer.clear();
        }
        if !buffer.is_empty() {
            buffer.push_str("\n\n");
        }
        buffer.push_str(paragraph);
    }
    if !buffer.trim().is_empty() {
        parts.push(Chapter {
            title: format!("Часть {}", parts.len() + 1),
            body: buffer.trim().to_string(),
        });
    }
    parts
}

fn local_name(raw: &[u8]) -> String {
    let name = String::from_utf8_lossy(raw).to_string();
    name.rsplit(':').next().unwrap_or(&name).to_string()
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                output.push(byte);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&output).into_owned()
}

/// Resolves `href` against the directory of `base` and flattens `..` segments.
fn resolve(base: &str, href: &str) -> String {
    let decoded = percent_decode(href.split('#').next().unwrap_or(href));
    let directory = match base.rfind('/') {
        Some(index) => &base[..index],
        None => "",
    };
    let combined = if decoded.starts_with('/') || directory.is_empty() {
        decoded.trim_start_matches('/').to_string()
    } else {
        format!("{directory}/{decoded}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for segment in combined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn html_to_text(html: &str) -> (String, Option<String>) {
    let mut reader = Reader::from_str(html);
    let mut text = String::new();
    let mut heading: Option<String> = None;
    let mut heading_buffer = String::new();
    let mut in_heading = false;
    let mut skip = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let name = local_name(event.name().as_ref());
                match name.as_str() {
                    "script" | "style" | "head" => skip += 1,
                    "h1" | "h2" | "h3" if heading.is_none() && skip == 0 => {
                        in_heading = true;
                        heading_buffer.clear();
                    }
                    "p" | "div" | "br" | "li" | "tr" | "blockquote" | "h1" | "h2" | "h3" | "h4"
                        if skip == 0 =>
                    {
                        text.push('\n');
                    }
                    _ => {}
                }
            }
            Ok(Event::End(event)) => {
                let name = local_name(event.name().as_ref());
                match name.as_str() {
                    "script" | "style" | "head" => skip = skip.saturating_sub(1),
                    "h1" | "h2" | "h3" if in_heading => {
                        in_heading = false;
                        let title = normalize(&heading_buffer);
                        if !title.is_empty() && heading.is_none() {
                            heading = Some(title);
                        }
                    }
                    "p" | "div" | "li" | "blockquote" | "h1" | "h2" | "h3" | "h4" if skip == 0 => {
                        text.push('\n');
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(event)) => {
                let name = local_name(event.name().as_ref());
                if matches!(name.as_str(), "br" | "hr") && skip == 0 {
                    text.push('\n');
                }
            }
            Ok(Event::Text(event)) => {
                if skip == 0 {
                    if in_heading {
                        heading_buffer.push_str(&String::from_utf8_lossy(&event));
                    } else {
                        text.push_str(&String::from_utf8_lossy(&event));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    (normalize(&text), heading)
}

fn read_zip_entry(archive: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(decode(&bytes))
}

fn parse_epub(bytes: &[u8], fallback_title: &str) -> ParsedBook {
    let cursor = Cursor::new(bytes);
    let mut archive = match zip::ZipArchive::new(cursor) {
        Ok(archive) => archive,
        Err(_) => return parse_plain_text(fallback_title, &decode(bytes)),
    };

    let container = read_zip_entry(&mut archive, "META-INF/container.xml").unwrap_or_default();
    let mut opf_path = String::new();
    {
        let mut reader = Reader::from_str(&container);
        loop {
            match reader.read_event() {
                Ok(Event::Empty(event)) | Ok(Event::Start(event))
                    if local_name(event.name().as_ref()) == "rootfile" =>
                {
                    for attribute in event.attributes().flatten() {
                        if local_name(attribute.key.as_ref()) == "full-path" {
                            opf_path = String::from_utf8_lossy(&attribute.value).to_string();
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }

    if opf_path.is_empty() {
        // Fall back to the first .opf in the archive.
        let names: Vec<String> = (0..archive.len())
            .filter_map(|index| archive.by_index(index).ok().map(|file| file.name().to_string()))
            .collect();
        if let Some(found) = names.iter().find(|name| name.to_lowercase().ends_with(".opf")) {
            opf_path = found.clone();
        }
    }
    if opf_path.is_empty() {
        return parse_plain_text(fallback_title, "");
    }

    let opf = read_zip_entry(&mut archive, &opf_path).unwrap_or_default();
    let mut title = String::new();
    let mut author = String::new();
    let mut manifest: HashMap<String, (String, String)> = HashMap::new();
    let mut spine: Vec<String> = Vec::new();
    {
        let mut reader = Reader::from_str(&opf);
        let mut field: Option<&'static str> = None;
        loop {
            match reader.read_event() {
                Ok(Event::Start(event)) => {
                    let name = local_name(event.name().as_ref());
                    match name.as_str() {
                        "title" => field = Some("title"),
                        "creator" => field = Some("creator"),
                        "item" => {
                            let mut id = String::new();
                            let mut href = String::new();
                            let mut media = String::new();
                            for attribute in event.attributes().flatten() {
                                let key = local_name(attribute.key.as_ref());
                                let value = String::from_utf8_lossy(&attribute.value).to_string();
                                match key.as_str() {
                                    "id" => id = value,
                                    "href" => href = value,
                                    "media-type" => media = value,
                                    _ => {}
                                }
                            }
                            if !id.is_empty() {
                                manifest.insert(id, (href, media));
                            }
                        }
                        "itemref" => {
                            for attribute in event.attributes().flatten() {
                                if local_name(attribute.key.as_ref()) == "idref" {
                                    spine.push(String::from_utf8_lossy(&attribute.value).to_string());
                                }
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::Empty(event)) => {
                    let name = local_name(event.name().as_ref());
                    match name.as_str() {
                        "item" => {
                            let mut id = String::new();
                            let mut href = String::new();
                            let mut media = String::new();
                            for attribute in event.attributes().flatten() {
                                let key = local_name(attribute.key.as_ref());
                                let value = String::from_utf8_lossy(&attribute.value).to_string();
                                match key.as_str() {
                                    "id" => id = value,
                                    "href" => href = value,
                                    "media-type" => media = value,
                                    _ => {}
                                }
                            }
                            if !id.is_empty() {
                                manifest.insert(id, (href, media));
                            }
                        }
                        "itemref" => {
                            for attribute in event.attributes().flatten() {
                                if local_name(attribute.key.as_ref()) == "idref" {
                                    spine.push(String::from_utf8_lossy(&attribute.value).to_string());
                                }
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::End(event)) => {
                    if matches!(local_name(event.name().as_ref()).as_str(), "title" | "creator") {
                        field = None;
                    }
                }
                Ok(Event::Text(event)) => {
                    let value = event.unescape().map(|text| text.into_owned()).unwrap_or_default();
                    match field {
                        Some("title") if title.is_empty() => title.push_str(value.trim()),
                        Some("creator") if author.is_empty() => author.push_str(value.trim()),
                        _ => {}
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }

    let mut chapters: Vec<Chapter> = Vec::new();
    for idref in &spine {
        let Some((href, media)) = manifest.get(idref) else { continue };
        if !media.is_empty()
            && !media.contains("html")
            && !media.contains("xml")
            && !media.contains("xhtml")
        {
            continue;
        }
        let path = resolve(&opf_path, href);
        let Some(document) = read_zip_entry(&mut archive, &path) else { continue };
        let (text, heading) = html_to_text(&document);
        if text.trim().is_empty() {
            continue;
        }
        let name = heading.unwrap_or_else(|| {
            let stem = path.rsplit('/').next().unwrap_or(&path);
            stem.split('.').next().unwrap_or(stem).to_string()
        });
        if text.trim().len() < 400 {
            if let Some(last) = chapters.last_mut() {
                last.body.push_str("\n\n");
                last.body.push_str(&text);
                continue;
            }
        }
        chapters.push(Chapter {
            title: name,
            body: text,
        });
    }

    if chapters.is_empty() {
        return parse_plain_text(fallback_title, "");
    }
    if title.trim().is_empty() {
        title = fallback_title.to_string();
    }

    ParsedBook {
        title: title.trim().to_string(),
        author: if author.trim().is_empty() { None } else { Some(author.trim().to_string()) },
        chapters,
    }
    .finish()
}

#[allow(unused_assignments)]
fn parse_fb2(bytes: &[u8], fallback_title: &str) -> ParsedBook {
    let source = decode(bytes);
    let mut reader = Reader::from_str(&source);
    let mut title = String::new();
    let mut author_first = String::new();
    let mut author_last = String::new();

    let mut section_depth = 0usize;
    let mut chapters: Vec<Chapter> = Vec::new();
    let mut current = Chapter::default();
    let mut in_title = false;
    let mut in_title_info = false;
    let mut field: Option<&'static str> = None;
    let mut title_buffer = String::new();
    let mut text_buffer = String::new();
    let mut in_author = false;
    let mut skip_binary = false;

    macro_rules! flush_chapter {
        () => {
            let body = normalize(&current.body);
            if !body.is_empty() {
                if current.title.trim().is_empty() {
                    current.title = format!("Глава {}", chapters.len() + 1);
                }
                chapters.push(Chapter {
                    title: current.title.trim().to_string(),
                    body,
                });
            }
            current = Chapter::default();
        };
    }

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let name = local_name(event.name().as_ref());
                match name.as_str() {
                    "binary" => skip_binary = true,
                    "title-info" => in_title_info = true,
                    "book-title" if in_title_info => field = Some("title"),
                    "first-name" if in_author => field = Some("first"),
                    "last-name" if in_author => field = Some("last"),
                    "author" if in_title_info => in_author = true,
                    "section" => {
                        if section_depth == 0 {
                            flush_chapter!();
                        }
                        section_depth += 1;
                    }
                    "title" if section_depth == 1 && !in_title => {
                        in_title = true;
                        title_buffer.clear();
                    }
                    "p" | "v" | "subtitle" if !in_title && section_depth > 0 && !skip_binary => {
                        text_buffer.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::End(event)) => {
                let name = local_name(event.name().as_ref());
                match name.as_str() {
                    "binary" => skip_binary = false,
                    "title-info" => in_title_info = false,
                    "author" => in_author = false,
                    "book-title" | "first-name" | "last-name" => field = None,
                    "title" if in_title => {
                        in_title = false;
                        if current.title.trim().is_empty() {
                            current.title = normalize(&title_buffer);
                        }
                    }
                    "section" => {
                        if section_depth > 0 {
                            section_depth -= 1;
                        }
                        if section_depth == 0 {
                            flush_chapter!();
                        }
                    }
                    "p" | "v" | "subtitle" if !in_title && !skip_binary => {
                        let paragraph = normalize(&text_buffer);
                        if !paragraph.is_empty() {
                            current.body.push_str(&paragraph);
                            current.body.push_str("\n\n");
                        }
                        text_buffer.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(event)) => {
                let name = local_name(event.name().as_ref());
                if name == "empty-line" && section_depth > 0 {
                    current.body.push('\n');
                }
            }
            Ok(Event::Text(event)) => {
                if skip_binary {
                    continue;
                }
                let value = event.unescape().map(|text| text.into_owned()).unwrap_or_default();
                if in_title {
                    title_buffer.push_str(&value);
                } else if let Some(kind) = field {
                    match kind {
                        "title" => title.push_str(value.trim()),
                        "first" => author_first.push_str(value.trim()),
                        "last" => author_last.push_str(value.trim()),
                        _ => {}
                    }
                } else if section_depth > 0 {
                    text_buffer.push_str(&value);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    flush_chapter!();

    if chapters.is_empty() {
        return parse_plain_text(fallback_title, "");
    }

    let author = format!("{} {}", author_first.trim(), author_last.trim())
        .trim()
        .to_string();
    if title.trim().is_empty() {
        title = fallback_title.to_string();
    }

    ParsedBook {
        title: title.trim().to_string(),
        author: if author.is_empty() { None } else { Some(author) },
        chapters,
    }
    .finish()
}

fn parse_pdf(bytes: &[u8], fallback_title: &str) -> Result<ParsedBook, String> {
    let text = pdf_extract::extract_text_from_mem(bytes)
        .map_err(|error| format!("Не удалось извлечь текст из PDF: {error}"))?;
    let cleaned = normalize(&text);
    if cleaned.trim().is_empty() {
        return Err("PDF не содержит текстового слоя — похоже, это скан.".to_string());
    }
    let chapters = split_plain(fallback_title, &cleaned);
    Ok(ParsedBook {
        title: fallback_title.to_string(),
        author: None,
        chapters,
    }
    .finish())
}

fn parse_plain_text(title: &str, text: &str) -> ParsedBook {
    let cleaned = normalize(text);
    ParsedBook {
        title: title.to_string(),
        author: None,
        chapters: split_plain(title, &cleaned),
    }
    .finish()
}

/// Entry point: picks a parser by file extension.
pub fn parse(path: &std::path::Path, bytes: &[u8]) -> Result<ParsedBook, String> {
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "Книга".to_string());
    let extension = path
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    let mut book = match extension.as_str() {
        "epub" => parse_epub(bytes, &stem),
        "fb2" => parse_fb2(bytes, &stem),
        "pdf" => parse_pdf(bytes, &stem)?,
        "txt" | "md" | "text" | "" => parse_plain_text(&stem, &decode(bytes)),
        other => return Err(format!("Формат «{other}» пока не поддерживается")),
    };

    if book.title.trim().is_empty() {
        book.title = stem;
    }
    book.author = book
        .author
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    // A book with no words is a failed import, not an empty book.
    let total: i64 = book.chapters.iter().map(|chapter| words(&chapter.body)).sum();
    if total == 0 {
        return Err("В книге не найдено текста.".to_string());
    }

    Ok(book)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::Path;

    fn epub_bytes(documents: &[(&str, &str)]) -> Vec<u8> {
        let mut items = String::new();
        let mut spine = String::new();
        for (index, _) in documents.iter().enumerate() {
            items.push_str(&format!(
                "<item id=\"c{index}\" href=\"ch{index}.xhtml\" media-type=\"application/xhtml+xml\"/>"
            ));
            spine.push_str(&format!("<itemref idref=\"c{index}\"/>"));
        }
        let opf = format!(
            "<?xml version=\"1.0\"?><package xmlns=\"http://www.idpf.org/2007/opf\"><metadata><dc:title xmlns:dc=\"http://purl.org/dc/elements/1.1/\">Test Book</dc:title><dc:creator xmlns:dc=\"http://purl.org/dc/elements/1.1/\">A. Author</dc:creator></metadata><manifest>{items}</manifest><spine>{spine}</spine></package>"
        );

        let mut buffer = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("META-INF/container.xml", options).unwrap();
            zip.write_all(b"<?xml version=\"1.0\"?><container><rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>").unwrap();
            zip.start_file("OEBPS/content.opf", options).unwrap();
            zip.write_all(opf.as_bytes()).unwrap();
            for (index, body) in documents.iter() {
                zip.start_file(format!("OEBPS/ch{index}.xhtml"), options).unwrap();
                zip.write_all(body.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn plain_text_with_headings() {
        let text = "Пролог\n\nПервый абзац пролога.\n\nГлава 1. Начало\n\nВторой абзац.\n\nГлава 2\n\nТретий абзац.\n";
        let book = parse(Path::new("book.txt"), text.as_bytes()).unwrap();
        assert_eq!(book.chapters.len(), 3);
        assert_eq!(book.chapters[1].title, "Глава 1. Начало");
    }

    #[test]
    fn windows_1251_text() {
        let text = "Глава 1\n\nПривет, мир. Это тестовый текст на русском языке, достаточно длинный.";
        let (encoded, _, _) = encoding_rs::WINDOWS_1251.encode(text);
        let book = parse(Path::new("win.txt"), &encoded).unwrap();
        assert!(book.chapters[0].body.contains("Привет"));
    }

    #[test]
    fn fb2_sections() {
        let fb2 = r#"<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
 <description><title-info><book-title>Дым</book-title><author><first-name>Иван</first-name><last-name>Петров</last-name></author></title-info></description>
 <body>
  <section><title><p>Пролог</p></title><p>Первый абзац.</p><p>Второй абзац.</p></section>
  <section><title><p>Глава первая</p></title><p>Тело главы.</p></section>
 </body>
</FictionBook>"#;
        let book = parse(Path::new("book.fb2"), fb2.as_bytes()).unwrap();
        assert_eq!(book.title, "Дым");
        assert_eq!(book.author.as_deref(), Some("Иван Петров"));
        assert_eq!(book.chapters.len(), 2);
        assert_eq!(book.chapters[0].title, "Пролог");
        assert!(book.chapters[1].body.contains("Тело главы"));
    }

    #[test]
    fn epub_spine_order() {
        let filler = "Длинный текст документа для проверки разбиения на главы. ".repeat(10);
        let first = format!("<html><body><h1>One</h1><p>Первый документ книги. {filler}</p></body></html>");
        let second = format!("<html><body><h1>Two</h1><p>Второй документ книги. {filler}</p></body></html>");
        let bytes = epub_bytes(&[("0", &first), ("1", &second)]);
        let book = parse(Path::new("book.epub"), &bytes).unwrap();
        assert_eq!(book.title, "Test Book");
        assert_eq!(book.author.as_deref(), Some("A. Author"));
        assert_eq!(book.chapters.len(), 2);
        assert_eq!(book.chapters[0].title, "One");
        assert_eq!(book.chapters[1].title, "Two");
        assert!(book.chapters[0].body.contains("Первый документ"));
    }

    #[test]
    fn headingless_text_is_split() {
        let paragraph = "Слово ".repeat(800);
        let text = format!("{}\n\n{}", paragraph, paragraph);
        let book = parse(Path::new("long.txt"), text.as_bytes()).unwrap();
        assert!(book.chapters.len() >= 2);
        assert!(book.chapters[0].title.starts_with("Часть"));
    }
}
