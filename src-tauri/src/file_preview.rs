//! A look inside a found file: the pages of a PDF, the text of a Word document, the cells of a
//! spreadsheet, a picture, or what a folder holds. Everything is read on this PC and only shown.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use windows::core::{Interface, HSTRING};
use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
use windows::Storage::StorageFile;
use windows::Storage::Streams::{DataReader, IInputStream, InMemoryRandomAccessStream};

use crate::file_search::is_in_cloud;
use crate::shelf::{thumbnail, THUMB_PX};

const PICTURE_PX: i32 = 720;
const PDF_PAGE_PX: u32 = 900;
const MAX_TEXT_BYTES: u64 = 64 * 1024;
const MAX_TEXT_CHARS: usize = 20_000;
/// Of one part of an Office file, unpacked. A preview never needs more, and a tiny file can hide gigabytes.
const MAX_PART_BYTES: u64 = 8 * 1024 * 1024;
const MAX_BLOCKS: usize = 120;
const MAX_ROWS: usize = 40;
const MAX_COLUMNS: usize = 12;
const MAX_NAMES: usize = 60;

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Preview {
    Picture { src: String },
    /// Its pages are asked for one by one.
    Pdf { pages: u32 },
    Page { blocks: Vec<Block> },
    Sheet { rows: Vec<Vec<String>> },
    Text { text: String },
    List { names: Vec<Name>, total: usize },
    /// Only the icon: a program, something locked, or a file that is still in the cloud.
    Nothing,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Block {
    look: Look,
    /// More than one only in a table row.
    cells: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Look {
    Heading,
    Bullet,
    Text,
    Row,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Name {
    name: String,
    dir: bool,
}

fn look_into(path: &str) -> Option<Preview> {
    let meta = fs::metadata(path).ok()?;
    if meta.is_dir() {
        return Some(folder(path));
    }
    if is_in_cloud(&meta) || meta.len() == 0 {
        return None;
    }
    let ending = Path::new(path).extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let own = match ending.as_str() {
        "pdf" => pdf_pages(path).map(|pages| Preview::Pdf { pages }),
        "docx" | "docm" | "dotx" => Zip::open(path).and_then(|mut z| document(&mut z)),
        "xlsx" | "xlsm" => Zip::open(path).and_then(|mut z| sheet(&mut z)),
        "pptx" | "pptm" | "ppsx" => Zip::open(path).and_then(|mut z| slides(&mut z)),
        "odt" | "ods" | "odp" => {
            Zip::open(path).and_then(|mut z| z.picture("Thumbnails/thumbnail.png", "png"))
        }
        "zip" => Zip::open(path).map(|z| z.list()),
        "svg" if meta.len() < 1024 * 1024 => fs::read(path).ok().map(|svg| Preview::Picture {
            src: format!("data:image/svg+xml;base64,{}", BASE64.encode(svg)),
        }),
        "lnk" | "exe" | "dll" => return None,
        _ => text(path),
    };
    own.or_else(|| {
        let (src, picture) = thumbnail(path, PICTURE_PX, false)?;
        picture.then_some(Preview::Picture { src })
    })
}

fn folder(path: &str) -> Preview {
    let mut names: Vec<Name> = fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| Name {
            name: e.file_name().to_string_lossy().into_owned(),
            dir: e.file_type().is_ok_and(|t| t.is_dir()),
        })
        .filter(|n| !n.name.eq_ignore_ascii_case("desktop.ini"))
        .collect();
    names.sort_by_cached_key(|n| (!n.dir, n.name.to_lowercase()));
    let total = names.len();
    names.truncate(MAX_NAMES);
    Preview::List { names, total }
}

// ---------------------------------------------------------------- plain text

fn text(path: &str) -> Option<Preview> {
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(MAX_TEXT_BYTES).read_to_end(&mut bytes).ok()?;
    let text: String = decode(&bytes)?.chars().take(MAX_TEXT_CHARS).collect();
    (!text.trim().is_empty()).then_some(Preview::Text { text })
}

/// None for anything that is not text. The end can be cut in the middle of a letter.
fn decode(bytes: &[u8]) -> Option<String> {
    let wide = |from: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| from([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    };
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Some(wide(u16::from_le_bytes));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Some(wide(u16::from_be_bytes));
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    // Rich text is text, but nobody can read it.
    if bytes.starts_with(b"{\\rtf") || bytes.starts_with(b"%PDF") {
        return None;
    }
    let odd = bytes.iter().filter(|&&b| b < 32 && !matches!(b, b'\t' | b'\n' | b'\r' | 12)).count();
    if bytes.contains(&0) || odd * 100 > bytes.len() {
        return None;
    }
    Some(match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(e) if e.error_len().is_none() => {
            String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned()
        }
        // Older Windows programs: one byte is one letter.
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    })
}

// ---------------------------------------------------------------- PDF, drawn by Windows itself

fn open_pdf(path: &str) -> Option<PdfDocument> {
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).ok()?.get().ok()?;
    PdfDocument::LoadFromFileAsync(&file).ok()?.get().ok()
}

fn pdf_pages(path: &str) -> Option<u32> {
    open_pdf(path)?.PageCount().ok().filter(|&pages| pages > 0)
}

fn pdf_page(path: &str, page: u32) -> Option<String> {
    let page = open_pdf(path)?.GetPage(page).ok()?;
    let options = PdfPageRenderOptions::new().ok()?;
    options.SetDestinationWidth(PDF_PAGE_PX).ok()?;
    let stream = InMemoryRandomAccessStream::new().ok()?;
    page.RenderWithOptionsToStreamAsync(&stream, &options).ok()?.get().ok()?;
    let size = stream.Size().ok()? as u32;
    stream.Seek(0).ok()?;
    let reader = DataReader::CreateDataReader(&stream.cast::<IInputStream>().ok()?).ok()?;
    let mut png = vec![0u8; reader.LoadAsync(size).ok()?.get().ok()? as usize];
    reader.ReadBytes(&mut png).ok()?;
    Some(format!("data:image/png;base64,{}", BASE64.encode(png)))
}

// ---------------------------------------------------------------- Office files: XML in a zip

struct Part {
    name: String,
    packed: bool,
    size: u64,
    at: u64,
}

struct Zip {
    file: File,
    parts: Vec<Part>,
}

fn u16_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as usize)
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?)))
}

impl Zip {
    /// Reads the table of contents at the end of the file. None for the kind made for over 4 GB.
    fn open(path: &str) -> Option<Self> {
        let mut file = File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        // The end record is 22 bytes long, and a comment of up to 64 KB can follow it.
        let tail_at = len.saturating_sub(22 + 65535);
        file.seek(SeekFrom::Start(tail_at)).ok()?;
        let mut tail = Vec::new();
        file.by_ref().take(22 + 65535).read_to_end(&mut tail).ok()?;
        let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06")?;
        let (size, at) = (u32_at(&tail, end + 12)?, u32_at(&tail, end + 16)?);
        if at + size > len {
            return None;
        }
        file.seek(SeekFrom::Start(at)).ok()?;
        let mut table = Vec::new();
        file.by_ref().take(size).read_to_end(&mut table).ok()?;

        let mut parts = Vec::new();
        let mut at = 0;
        while table.get(at..at + 4) == Some(b"PK\x01\x02") {
            let name_len = u16_at(&table, at + 28)?;
            parts.push(Part {
                name: String::from_utf8_lossy(table.get(at + 46..at + 46 + name_len)?).into_owned(),
                packed: u16_at(&table, at + 10)? == 8,
                size: u32_at(&table, at + 20)?,
                at: u32_at(&table, at + 42)?,
            });
            at += 46 + name_len + u16_at(&table, at + 30)? + u16_at(&table, at + 32)?;
        }
        Some(Self { file, parts })
    }

    fn read(&mut self, name: &str) -> Option<Vec<u8>> {
        let part = self.parts.iter().find(|p| p.name.eq_ignore_ascii_case(name))?;
        let mut head = [0u8; 30];
        self.file.seek(SeekFrom::Start(part.at)).ok()?;
        self.file.read_exact(&mut head).ok()?;
        let skip = u16_at(&head, 26)? + u16_at(&head, 28)?;
        self.file.seek(SeekFrom::Current(skip as i64)).ok()?;
        let raw = self.file.by_ref().take(part.size);
        let mut bytes = Vec::new();
        if part.packed {
            flate2::read::DeflateDecoder::new(raw).take(MAX_PART_BYTES).read_to_end(&mut bytes).ok()?;
        } else {
            raw.take(MAX_PART_BYTES).read_to_end(&mut bytes).ok()?;
        }
        Some(bytes)
    }

    fn xml(&mut self, name: &str) -> Option<String> {
        Some(String::from_utf8_lossy(&self.read(name)?).into_owned())
    }

    fn picture(&mut self, name: &str, kind: &str) -> Option<Preview> {
        let src = format!("data:image/{kind};base64,{}", BASE64.encode(self.read(name)?));
        Some(Preview::Picture { src })
    }

    fn list(&self) -> Preview {
        let files = self.parts.iter().filter(|p| !p.name.ends_with('/'));
        let names = files
            .clone()
            .take(MAX_NAMES)
            .map(|p| Name { name: p.name.clone(), dir: false })
            .collect();
        Preview::List { names, total: files.count() }
    }
}

enum Xml<'a> {
    /// Name without its prefix, attributes as written, and whether it has no content.
    Open(&'a str, &'a str, bool),
    Close(&'a str),
    Text(String),
}

/// Walks through XML and stops when `each` returns false. Copes with a missing end, because long parts
/// are cut off.
fn read_xml(xml: &str, mut each: impl FnMut(Xml) -> bool) {
    let mut rest = xml;
    while let Some(at) = rest.find('<') {
        if at > 0 && !each(Xml::Text(unescape(&rest[..at]))) {
            return;
        }
        let Some(end) = rest[at..].find('>') else { return };
        let tag = &rest[at + 1..at + end];
        rest = &rest[at + end + 1..];
        if tag.starts_with(['?', '!']) {
            continue;
        }
        let go_on = if let Some(name) = tag.strip_prefix('/') {
            each(Xml::Close(local(name.trim_end())))
        } else {
            let empty = tag.ends_with('/');
            let tag = tag.trim_end_matches('/');
            let (name, attributes) = tag.split_once(char::is_whitespace).unwrap_or((tag, ""));
            each(Xml::Open(local(name), attributes, empty))
        };
        if !go_on {
            return;
        }
    }
}

fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest.find(';').filter(|&end| end < 12);
        let letter = end.and_then(|end| match &rest[1..end] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            code => {
                let code = code.strip_prefix('#')?;
                let number = match code.strip_prefix('x') {
                    Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                    None => code.parse().ok()?,
                };
                char::from_u32(number)
            }
        });
        match (letter, end) {
            (Some(letter), Some(end)) => {
                out.push(letter);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// An attribute by its name without prefix.
fn attribute(attributes: &str, wanted: &str) -> Option<String> {
    let mut rest = attributes;
    while let Some((name, after)) = rest.split_once('=') {
        let after = after.trim_start();
        let quote = after.chars().next()?;
        let (value, next) = after[1..].split_once(quote)?;
        if name.trim().rsplit(':').next() == Some(wanted) {
            return Some(unescape(value));
        }
        rest = next;
    }
    None
}

fn document(zip: &mut Zip) -> Option<Preview> {
    let blocks = paragraphs(&zip.xml("word/document.xml")?);
    (!blocks.is_empty()).then_some(Preview::Page { blocks })
}

fn slides(zip: &mut Zip) -> Option<Preview> {
    // The first slide as PowerPoint drew it. Not every program saves one.
    if let Some(picture) = zip.picture("docProps/thumbnail.jpeg", "jpeg") {
        return Some(picture);
    }
    let blocks: Vec<Block> = (1..=10)
        .map_while(|n| zip.xml(&format!("ppt/slides/slide{n}.xml")))
        .flat_map(|xml| paragraphs(&xml))
        .take(MAX_BLOCKS)
        .collect();
    (!blocks.is_empty()).then_some(Preview::Page { blocks })
}

/// The paragraphs and table rows of a Word document or a slide, which use the same names for them.
fn paragraphs(xml: &str) -> Vec<Block> {
    struct Paragraph {
        text: String,
        look: Look,
    }
    let mut blocks = Vec::new();
    // A text box is a paragraph within a paragraph.
    let mut open: Vec<Paragraph> = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut in_text, mut in_run, mut in_title, mut in_fallback) = (false, false, false, false);
    read_xml(xml, |part| {
        match part {
            // The same text box again, for older programs.
            Xml::Open("Fallback", _, false) => in_fallback = true,
            Xml::Close("Fallback") => in_fallback = false,
            _ if in_fallback => {}
            Xml::Open("sp", ..) => in_title = false,
            Xml::Open("ph", attributes, _) => {
                in_title = attribute(attributes, "type").is_some_and(|t| t == "title" || t == "ctrTitle");
            }
            Xml::Open("p", _, false) => open.push(Paragraph {
                text: String::new(),
                look: if in_title { Look::Heading } else { Look::Text },
            }),
            Xml::Open("pStyle", attributes, _) => {
                let style = attribute(attributes, "val").unwrap_or_default().to_lowercase();
                if let Some(p) = open.last_mut() {
                    if style.starts_with("heading") || style == "title" {
                        p.look = Look::Heading;
                    } else if style.starts_with("list") && p.look == Look::Text {
                        p.look = Look::Bullet;
                    }
                }
            }
            Xml::Open("outlineLvl", ..) => {
                open.last_mut().into_iter().for_each(|p| p.look = Look::Heading);
            }
            Xml::Open("numPr", _, false) => {
                open.last_mut().filter(|p| p.look == Look::Text).into_iter().for_each(|p| p.look = Look::Bullet);
            }
            Xml::Open("r", _, false) => in_run = true,
            Xml::Close("r") => in_run = false,
            Xml::Open("t", _, false) => in_text = true,
            Xml::Close("t") => in_text = false,
            // Outside of a run it describes where the tab stops are.
            Xml::Open("tab", ..) if in_run => {
                open.last_mut().into_iter().for_each(|p| p.text.push('\t'));
            }
            Xml::Open("br" | "cr", ..) => {
                open.last_mut().into_iter().for_each(|p| p.text.push('\n'));
            }
            Xml::Text(text) if in_text => {
                open.last_mut().into_iter().for_each(|p| p.text.push_str(&text));
            }
            Xml::Open("tr", _, false) => rows.push(Vec::new()),
            Xml::Open("tc", _, false) => {
                rows.last_mut().into_iter().for_each(|row| row.push(String::new()));
            }
            Xml::Close("tr") => {
                let cells = rows.pop().unwrap_or_default();
                if cells.iter().any(|c| !c.is_empty()) {
                    blocks.push(Block { look: Look::Row, cells });
                }
            }
            Xml::Close("p") => {
                let Some(p) = open.pop() else { return true };
                let text = p.text.trim();
                if text.is_empty() {
                    return true;
                }
                if let Some(cell) = rows.last_mut().and_then(|row| row.last_mut()) {
                    if !cell.is_empty() {
                        cell.push('\n');
                    }
                    cell.push_str(text);
                } else {
                    blocks.push(Block { look: p.look, cells: vec![text.to_string()] });
                }
            }
            _ => {}
        }
        blocks.len() < MAX_BLOCKS
    });
    blocks
}

/// How a number is meant to be shown.
#[derive(Clone, Copy, PartialEq)]
enum Format {
    Plain,
    Date,
    Time,
    Percent,
}

fn sheet(zip: &mut Zip) -> Option<Preview> {
    let xml = zip.xml("xl/worksheets/sheet1.xml")?;
    let texts = zip.xml("xl/sharedStrings.xml").map(|x| shared_texts(&x)).unwrap_or_default();
    let formats = zip.xml("xl/styles.xml").map(|x| cell_formats(&x)).unwrap_or_default();
    let rows = cells(&xml, &texts, &formats);
    (!rows.is_empty()).then_some(Preview::Sheet { rows })
}

fn shared_texts(xml: &str) -> Vec<String> {
    let mut texts = Vec::new();
    // Phonetic hints for Japanese would show every word twice.
    let (mut in_text, mut in_hint) = (false, false);
    read_xml(xml, |part| {
        match part {
            Xml::Open("si", ..) => texts.push(String::new()),
            Xml::Open("rPh", _, false) => in_hint = true,
            Xml::Close("rPh") => in_hint = false,
            Xml::Open("t", _, false) => in_text = !in_hint,
            Xml::Close("t") => in_text = false,
            Xml::Text(text) if in_text => {
                texts.last_mut().into_iter().for_each(|t| t.push_str(&text));
            }
            _ => {}
        }
        true
    });
    texts
}

/// For every cell style, what its numbers are.
fn cell_formats(xml: &str) -> Vec<Format> {
    let (mut dates, mut times, mut percents) = (HashSet::new(), HashSet::new(), HashSet::new());
    let mut formats = Vec::new();
    let mut in_cells = false;
    read_xml(xml, |part| {
        match part {
            Xml::Open("numFmt", attributes, _) => {
                let id = attribute(attributes, "numFmtId").unwrap_or_default();
                let code = attribute(attributes, "formatCode").unwrap_or_default().to_lowercase();
                // Words in quotes and colours in brackets are not part of the pattern.
                let mut quoted = false;
                let mut depth = 0;
                let code: String = code
                    .chars()
                    .filter(|c| {
                        match c {
                            '"' => quoted = !quoted,
                            '[' => depth += 1,
                            ']' => depth -= 1,
                            _ => return !quoted && depth == 0,
                        }
                        false
                    })
                    .collect();
                if code.contains(['y', 'd']) {
                    dates.insert(id);
                } else if code.contains(['h', 's']) {
                    times.insert(id);
                } else if code.contains('%') {
                    percents.insert(id);
                }
            }
            Xml::Open("cellXfs", ..) => in_cells = true,
            Xml::Close("cellXfs") => return false,
            Xml::Open("xf", attributes, _) if in_cells => {
                let id = attribute(attributes, "numFmtId").unwrap_or_default();
                formats.push(match id.parse().unwrap_or(0) {
                    14..=17 | 22 => Format::Date,
                    18..=21 | 45..=47 => Format::Time,
                    9 | 10 => Format::Percent,
                    _ if dates.contains(&id) => Format::Date,
                    _ if times.contains(&id) => Format::Time,
                    _ if percents.contains(&id) => Format::Percent,
                    _ => Format::Plain,
                });
            }
            _ => {}
        }
        true
    });
    formats
}

/// "C7" is the third column.
fn column(reference: &str) -> Option<usize> {
    let letters = reference.bytes().take_while(u8::is_ascii_uppercase).take(3);
    letters.fold(0, |n, b| n * 26 + usize::from(b - b'A') + 1).checked_sub(1)
}

fn cells(xml: &str, texts: &[String], formats: &[Format]) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut at, mut kind, mut format, mut raw) = (0, String::new(), Format::Plain, String::new());
    let mut in_value = false;
    read_xml(xml, |part| {
        match part {
            Xml::Open("row", ..) => {
                rows.push(Vec::new());
                at = 0;
            }
            Xml::Open("c", attributes, empty) => {
                at = attribute(attributes, "r").and_then(|r| column(&r)).unwrap_or(at);
                kind = attribute(attributes, "t").unwrap_or_default();
                format = attribute(attributes, "s")
                    .and_then(|s| formats.get(s.parse::<usize>().ok()?).copied())
                    .unwrap_or(Format::Plain);
                raw.clear();
                if empty {
                    at += 1;
                }
            }
            Xml::Open("v" | "t", _, false) => in_value = true,
            Xml::Close("v" | "t") => in_value = false,
            Xml::Text(text) if in_value => raw.push_str(&text),
            Xml::Close("c") => {
                let shown = match kind.as_str() {
                    "s" => raw.parse().ok().and_then(|n: usize| texts.get(n)).cloned().unwrap_or_default(),
                    "b" => if raw == "1" { "TRUE" } else { "FALSE" }.to_string(),
                    "" | "n" => number(&raw, format),
                    _ => raw.clone(),
                };
                if let Some(row) = rows.last_mut().filter(|_| at < MAX_COLUMNS && !shown.is_empty()) {
                    row.resize(row.len().max(at + 1), String::new());
                    row[at] = shown;
                }
                at += 1;
            }
            Xml::Close("row") => return rows.len() < MAX_ROWS,
            _ => {}
        }
        true
    });
    while rows.last().is_some_and(Vec::is_empty) {
        rows.pop();
    }
    rows
}

fn number(raw: &str, format: Format) -> String {
    let Ok(value) = raw.parse::<f64>() else { return raw.to_string() };
    // Without the tail of 0.30000000000000004.
    let short = |v: f64| ((v * 1e4).round() / 1e4).to_string();
    let clock = || {
        let minutes = (value.rem_euclid(1.0) * 1440.0).round() as u32 % 1440;
        format!("{}:{:02}", minutes / 60, minutes % 60)
    };
    match format {
        Format::Percent => format!("{}%", short(value * 100.0)),
        Format::Date if (1.0..2_958_466.0).contains(&value) => {
            let (year, month, day) = date(value as i64);
            const MONTHS: [&str; 12] =
                ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            format!("{day} {} {year}", MONTHS[month as usize - 1])
        }
        Format::Time if value >= 0.0 && value < 1.0 => clock(),
        _ => short(value),
    }
}

/// Spreadsheets count days from the end of 1899.
fn date(serial: i64) -> (i64, i64, i64) {
    // Days since 1 March of the year 0, then the usual calendar arithmetic on 400-year blocks.
    let days = serial - 25_569 + 719_468;
    let (era, day) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let year = year + era * 400 + i64::from(month >= 10);
    (year, if month < 10 { month + 3 } else { month - 9 }, day - (153 * month + 2) / 5 + 1)
}

// ---------------------------------------------------------------- for the island

async fn aside<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

/// The small picture in front of a result, and whether it shows the file itself.
#[tauri::command]
pub async fn get_file_thumb(path: String, cloud: bool) -> Result<Option<(String, bool)>, String> {
    aside(move || thumbnail(&path, THUMB_PX, cloud)).await
}

#[tauri::command]
pub async fn get_file_preview(path: String) -> Result<Preview, String> {
    aside(move || look_into(&path).unwrap_or(Preview::Nothing)).await
}

#[tauri::command]
pub async fn get_pdf_page(path: String, page: u32) -> Result<Option<String>, String> {
    aside(move || pdf_page(&path, page)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(look: Look, cells: &[&str]) -> Block {
        Block { look, cells: cells.iter().map(|c| c.to_string()).collect() }
    }

    #[test]
    fn reads_a_word_document_even_if_its_end_is_missing() {
        let xml = r#"<?xml version="1.0"?><w:document><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>Trip &amp; plan</w:t></w:r></w:p>
            <w:p><w:r><w:t xml:space="preserve">Leave at </w:t></w:r><w:r><w:t>9</w:t><w:tab/><w:t>sharp</w:t></w:r></w:p>
            <w:p/><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Tickets</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Hotel</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>&#8377;4000</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:p><w:r><w:t>Last one</w:t></w:r></w:p><w:p><w:r><w:t>cut o"#;
        assert_eq!(
            paragraphs(xml),
            [
                block(Look::Heading, &["Trip & plan"]),
                block(Look::Text, &["Leave at 9\tsharp"]),
                block(Look::Bullet, &["Tickets"]),
                block(Look::Row, &["Hotel", "₹4000"]),
                block(Look::Text, &["Last one"]),
            ]
        );
    }

    #[test]
    fn a_text_box_shows_once() {
        let xml = r#"<w:p><w:r><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>In the box</w:t></w:r></w:p></mc:Choice>
            <mc:Fallback><w:p><w:r><w:t>In the box</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>Around it</w:t></w:r></w:p>"#;
        assert_eq!(paragraphs(xml), [block(Look::Text, &["In the box"]), block(Look::Text, &["Around it"])]);
    }

    #[test]
    fn reads_the_cells_of_a_spreadsheet() {
        let formats = cell_formats(
            r#"<numFmts><numFmt numFmtId="164" formatCode="[$-409]d\-mmm"/><numFmt numFmtId="165" formatCode="0.0&quot; days&quot;"/></numFmts>
            <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="9"/></cellXfs>"#,
        );
        let texts = shared_texts("<sst><si><t>Day</t></si><si><r><t>Co</t></r><r><t>st</t></r><rPh><t>x</t></rPh></si></sst>");
        let xml = r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
            <row r="2"><c r="A2" s="1"><v>46381</v></c><c r="B2" s="2"/><c r="C2" s="2"><f>A1*2</f><v>0.30000000000000004</v></c><c r="D2" s="3"><v>0.45</v></c></row>
            <row r="3"><c r="A3" t="inlineStr"><is><t>Sum</t></is></c><c r="ZZ3"><v>1</v></c></row><row r="4"/></sheetData>"#;
        assert_eq!(
            cells(xml, &texts, &formats),
            [vec!["Day", "", "Cost"], vec!["25 Dec 2026", "", "0.3", "45%"], vec!["Sum"]]
        );
    }

    #[test]
    fn knows_the_calendar() {
        assert_eq!(date(1), (1899, 12, 31));
        assert_eq!(date(36_585), (2000, 2, 29));
        assert_eq!(date(36_586), (2000, 3, 1));
        assert_eq!(date(45_658), (2025, 1, 1));
    }

    #[test]
    fn tells_text_from_everything_else() {
        assert_eq!(decode("Größe\nநன்றி".as_bytes()).unwrap(), "Größe\nநன்றி");
        assert_eq!(decode(&"Größe".as_bytes()[..3]).unwrap(), "Gr");
        assert_eq!(decode(b"Gr\xF6\xDFe").unwrap(), "Größe");
        assert_eq!(decode(&[0xFF, 0xFE, b'H', 0, b'i', 0]).unwrap(), "Hi");
        assert!(decode(b"MZ\x90\0\x03\0\0").is_none());
        assert!(decode(b"{\\rtf1 hello}").is_none());
    }

    #[test]
    fn a_broken_zip_is_no_document() {
        let path = std::env::temp_dir().join(format!("windai-zip-{}.docx", uuid::Uuid::new_v4()));
        let path = path.to_string_lossy();
        for bytes in [&b"PK\x05\x06"[..], &[b"PK\x05\x06".as_slice(), &[0xFF; 18]].concat(), b"nothing"] {
            fs::write(&*path, bytes).unwrap();
            assert!(Zip::open(&path).is_none_or(|mut z| document(&mut z).is_none()));
        }
        fs::remove_file(&*path).unwrap();
    }

    /// `WINDAI_PREVIEW=<folder> cargo test --release looks_into -- --ignored --nocapture`
    #[test]
    #[ignore = "needs a folder with sample files"]
    fn looks_into_samples() {
        for file in fs::read_dir(std::env::var("WINDAI_PREVIEW").unwrap()).unwrap().flatten() {
            let path = file.path().to_string_lossy().into_owned();
            let start = std::time::Instant::now();
            let preview = look_into(&path);
            let took = start.elapsed();
            let shown: String = format!("{preview:?}").chars().take(260).collect();
            println!("{} in {took:?}\n   {shown}", file.file_name().to_string_lossy());
            if let Some(Preview::Pdf { .. }) = preview {
                let start = std::time::Instant::now();
                let page = pdf_page(&path, 0).unwrap();
                println!("   first page {} KB in {:?}", page.len() / 1024, start.elapsed());
            }
        }
    }
}
