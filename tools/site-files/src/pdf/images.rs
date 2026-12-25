//! Gets a post's images ready for paper: one frame, no bigger than print needs.

use std::{fs, io::Cursor, path::Path};

use anyhow::{Context, Result, ensure};
use image::{
    AnimationDecoder, DynamicImage, ImageFormat, ImageReader,
    codecs::{gif::GifDecoder, jpeg::JpegEncoder, webp::WebPDecoder},
    imageops::FilterType,
};
use percent_encoding::percent_decode_str;
use url::Url;

const MAX_WIDTH_PT: f64 = 468.0; // the text column in template.typ
const MAX_HEIGHT_PT: f64 = 324.0; // leaves room for text on the page
const MAX_WIDTH_PX: u32 = 1400; // about 200 dpi at full width

pub struct Image {
    pub bytes: Vec<u8>,
    pub width_pt: f64,
    /// The file name Typst knows it by
    pub name: String,
}

/// The file in dist/ that a page's image `src` refers to.
fn local_path(page: &Url, src: &str) -> Result<String> {
    let url = page.join(src)?;
    ensure!(
        url.origin() == page.origin(),
        "not one of the site's own files"
    );
    let path = percent_decode_str(url.path()).decode_utf8()?;
    Ok(path.trim_start_matches('/').to_owned())
}

/// Reads an image that `page` shows, such as /assets/writing/cover.jpg.
pub fn load(dist: &Path, page: &Url, src: &str, index: usize) -> Result<Image> {
    let path = fs::canonicalize(dist.join(local_path(page, src)?))?;
    ensure!(path.starts_with(dist), "outside the built site");
    let original = fs::read(path)?;
    let format = image::guess_format(&original)?;
    let mut picture = decode(&original, format)?;

    let (width, height) = (f64::from(picture.width()), f64::from(picture.height()));
    let scale = (MAX_WIDTH_PT / width).min(MAX_HEIGHT_PT / height).min(0.75); // 96 px per inch
    let width_pt = width * scale;

    let resized = picture.width() > MAX_WIDTH_PX;
    if resized {
        picture = picture.resize(MAX_WIDTH_PX, u32::MAX, FilterType::Lanczos3);
    }
    let (bytes, extension) = if format == ImageFormat::Jpeg && !resized {
        (original, "jpg")
    } else {
        encode(&picture)?
    };
    Ok(Image {
        bytes,
        width_pt,
        name: format!("{index}.{extension}"),
    })
}

/// An animation's last frame, where it has finished; its first is often blank.
fn decode(bytes: &[u8], format: ImageFormat) -> Result<DynamicImage> {
    let frames = match format {
        ImageFormat::Gif => Some(GifDecoder::new(Cursor::new(bytes))?.into_frames()),
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(Cursor::new(bytes))?;
            decoder.has_animation().then(|| decoder.into_frames())
        }
        _ => None,
    };
    Ok(match frames {
        Some(frames) => {
            let last = frames.last().context("no frames")??;
            DynamicImage::ImageRgba8(last.into_buffer())
        }
        None => ImageReader::with_format(Cursor::new(bytes), format).decode()?,
    })
}

/// PDFs can't hold WebP, so use whichever of JPEG and PNG is smaller.
fn encode(picture: &DynamicImage) -> Result<(Vec<u8>, &'static str)> {
    let mut png = Vec::new();
    picture.write_to(&mut Cursor::new(&mut png), ImageFormat::Png)?;
    let opaque = !picture.color().has_alpha() || picture.to_rgba8().pixels().all(|p| p[3] == 255);
    if opaque {
        let mut jpeg = Vec::new();
        picture
            .to_rgb8()
            .write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, 85))?;
        if jpeg.len() < png.len() {
            return Ok((jpeg, "jpg"));
        }
    }
    Ok((png, "png"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_urls_become_file_names() {
        let page = Url::parse("https://alexkan.xyz/writing/t").unwrap();
        let path = |src| local_path(&page, src).ok();
        assert_eq!(path("/assets/a.png?v=2#x").as_deref(), Some("assets/a.png"));
        assert_eq!(path("/assets/a%20b.png").as_deref(), Some("assets/a b.png"));
        assert_eq!(path("b.png").as_deref(), Some("writing/b.png"));
        assert_eq!(path("https://example.com/a.png"), None);
    }
}
