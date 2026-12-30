import base64
import binascii
import io
import math
import re
from typing import Literal

import pillow_heif
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field

# Files travel as base64 text in the job input and output, so the caps stay small.
MAX_FILE_BYTES = 8 * 1024 * 1024
# Decoded pixels, checked from the header before any pixel is decoded (decompression bombs).
MAX_PIXELS = 40_000_000
READ_FORMATS = ["PNG", "JPEG", "WEBP", "HEIF"]
WRITE_FORMATS = {"png": "PNG", "jpeg": "JPEG", "webp": "WEBP"}
HEX_COLOR = re.compile(r"#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?")
ORIENTATION_TAG = 0x0112

pillow_heif.register_heif_opener()


class ImageIn(BaseModel):
    operation: Literal["info", "resize", "crop", "rotate", "blur", "border", "convert"] = Field(
        description="What to do: info reads the size, format and EXIF orientation, resize scales, crop cuts a box, rotate turns or flips, blur softens, border adds a frame, convert changes the format."
    )
    file: str = Field(default="", description="The image as base64 text, up to 8 MiB and 40 megapixels: PNG, JPEG, WebP, HEIC or HEIF.")
    width: int = Field(default=0, ge=0, description="For resize: the target width in pixels, 0 to follow the height. For crop: the width of the box.")
    height: int = Field(default=0, ge=0, description="For resize: the target height in pixels, 0 to follow the width. For crop: the height of the box.")
    fit: Literal["", "contain", "cover", "exact"] = Field(
        default="",
        description="For resize with width and height: contain fits inside the box, cover fills it and cuts the overflow, exact stretches. Empty means contain.",
    )
    upscale: bool = Field(default=False, description="For resize: allow a side to grow past the input. Off keeps every side at most its input size.")
    left: int = Field(default=0, ge=0, description="For crop: the left edge of the box, in pixels from the left.")
    top: int = Field(default=0, ge=0, description="For crop: the top edge of the box, in pixels from the top.")
    angle: int = Field(default=0, ge=-360, le=360, description="For rotate: degrees clockwise. An angle that is not a multiple of 90 widens the canvas, with transparent corners, white in JPEG.")
    flip: Literal["", "horizontal", "vertical", "both"] = Field(default="", description="For rotate: flip after turning. Empty means no flip.")
    radius: float = Field(default=2, gt=0, le=100, description="For blur: the Gaussian blur radius in pixels.")
    borderWidth: int = Field(default=10, ge=1, le=1000, description="For border: the width of the frame on each side, in pixels.")
    borderColor: str = Field(default="#000000", description='For border: the frame color as "#rrggbb" or "#rrggbbaa". Empty means black.')
    format: Literal["", "png", "jpeg", "webp"] = Field(
        default="",
        description="The format of the new image. Empty keeps the input format, and HEIC or HEIF becomes JPEG. convert needs it.",
    )
    quality: int = Field(default=85, ge=1, le=100, description="For a JPEG or WebP result: 1 to 100, higher is larger and sharper.")


class ImageOut(BaseModel):
    width: int = Field(description="The width in pixels of the image read, or of the new image.")
    height: int = Field(description="The height in pixels of the image read, or of the new image.")
    format: str = Field(description="PNG, JPEG, WEBP or HEIF: the format of the image read, or of the new image.")
    mode: str = Field(description="The pixel mode, such as RGB, RGBA or L.")
    orientation: int = Field(default=0, description="For info: the EXIF orientation, 1 to 8, or 0 when the image has none.")
    frames: int = Field(default=1, description="The number of frames in the image read. Only the first frame is edited.")
    sizeBytes: int = Field(description="The size in bytes of the image read, or of the new image.")
    file: str = Field(default="", description="For every operation but info: the new image as base64 text, with no EXIF or XMP metadata.")


def _open(data: str) -> tuple[Image.Image, int]:
    """Decode the base64 text and open the image header. No pixel is decoded yet."""
    if not data:
        raise ValueError("file is missing. Send the image as base64 text.")
    if len(data) > MAX_FILE_BYTES * 4 // 3 + 4:
        raise ValueError(f"file is larger than {MAX_FILE_BYTES} bytes.")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("file is not valid base64.") from None
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError(f"file is larger than {MAX_FILE_BYTES} bytes.")
    try:
        image = Image.open(io.BytesIO(raw), mode="r", formats=READ_FORMATS)
    except UnidentifiedImageError:
        raise ValueError("file is not a PNG, JPEG, WebP, HEIC or HEIF image.") from None
    except Image.DecompressionBombError:
        # Pillow's own guard trips first only far above MAX_PIXELS.
        raise ValueError(f"file has more than {MAX_PIXELS} pixels.") from None
    except (OSError, ValueError, SyntaxError):
        raise ValueError("file is not an image that can be read.") from None
    width, height = image.size
    if width * height > MAX_PIXELS:
        raise ValueError(f"file is {width}x{height} pixels, more than {MAX_PIXELS} in all.")
    return image, len(raw)


def _orientation(image: Image.Image) -> int:
    try:
        value = image.getexif().get(ORIENTATION_TAG, 0)
    except Exception:  # A broken EXIF block only loses the orientation.
        return 0
    return value if isinstance(value, int) and 1 <= value <= 8 else 0


def _load(image: Image.Image) -> Image.Image:
    """Decode the first frame, turn it upright by its EXIF orientation, and bring it to RGB or RGBA."""
    try:
        image.seek(0)
        image.load()
        upright = ImageOps.exif_transpose(image)
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError):
        raise ValueError("file is not an image that can be read.") from None
    if upright.mode in ("I", "I;16", "I;16B", "I;16L", "I;16N"):
        upright = upright.convert("I").point(lambda value: value * (1 / 256)).convert("L")
    alpha = upright.mode in ("RGBA", "LA", "PA", "RGBa", "La") or "transparency" in upright.info
    return upright.convert("RGBA" if alpha else "RGB")


def _check_pixels(width: int, height: int) -> None:
    if width * height > MAX_PIXELS:
        raise ValueError(f"The result would be {width}x{height} pixels, more than {MAX_PIXELS} in all.")


def _resize(image: Image.Image, width: int, height: int, fit: str, upscale: bool) -> Image.Image:
    if not width and not height:
        raise ValueError("resize needs width, height or both.")
    w0, h0 = image.size
    if width and height and fit == "exact":
        target = (width, height) if upscale else (min(width, w0), min(height, h0))
        _check_pixels(*target)
        return image.resize(target, Image.Resampling.LANCZOS)
    if width and height and fit == "cover":
        scale = max(width / w0, height / h0)
        if not upscale:
            scale = min(scale, 1)
        box = (min(width, round(w0 * scale)), min(height, round(h0 * scale)))
        _check_pixels(*box)
        return ImageOps.fit(image, box, Image.Resampling.LANCZOS)
    scales = [s for s in (width / w0 if width else 0, height / h0 if height else 0) if s]
    scale = min(scales)
    if not upscale:
        scale = min(scale, 1)
    target = (max(1, round(w0 * scale)), max(1, round(h0 * scale)))
    _check_pixels(*target)
    return image if target == image.size else image.resize(target, Image.Resampling.LANCZOS)


def _crop(image: Image.Image, left: int, top: int, width: int, height: int) -> Image.Image:
    w0, h0 = image.size
    if not width or not height:
        raise ValueError("crop needs a width and a height of at least 1.")
    if left + width > w0 or top + height > h0:
        raise ValueError(f"The crop box {left},{top} {width}x{height} is outside the {w0}x{h0} image.")
    return image.crop((left, top, left + width, top + height))


def _rotate(image: Image.Image, angle: int, flip: str) -> Image.Image:
    if angle % 360 == 0 and not flip:
        raise ValueError("rotate needs an angle that is not 0, or a flip.")
    turns = {90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}
    clockwise = angle % 360
    if clockwise in turns:
        image = image.transpose(turns[clockwise])
    elif clockwise:
        w0, h0 = image.size
        rad = math.radians(clockwise)
        _check_pixels(
            math.ceil(abs(w0 * math.cos(rad)) + abs(h0 * math.sin(rad))),
            math.ceil(abs(w0 * math.sin(rad)) + abs(h0 * math.cos(rad))),
        )
        image = image.convert("RGBA").rotate(-clockwise, Image.Resampling.BICUBIC, expand=True, fillcolor=(0, 0, 0, 0))
    if flip in ("horizontal", "both"):
        image = image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    if flip in ("vertical", "both"):
        image = image.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    return image


def _border(image: Image.Image, width: int, color: str) -> Image.Image:
    match = HEX_COLOR.fullmatch(color or "#000000")
    if not match:
        raise ValueError(f'borderColor "{color}" is not a color such as "#000000" or "#00000080".')
    rgb = tuple(int(match.group(1)[i : i + 2], 16) for i in (0, 2, 4))
    alpha = int(match.group(2), 16) if match.group(2) else 255
    _check_pixels(image.width + 2 * width, image.height + 2 * width)
    if alpha < 255 or image.mode == "RGBA":
        return ImageOps.expand(image.convert("RGBA"), width, (*rgb, alpha))
    return ImageOps.expand(image, width, rgb)


def _write(picture: Image.Image, fmt: str, quality: int, icc: bytes | None) -> tuple[bytes, str]:
    """Encode with no EXIF or XMP. Only the ICC color profile is kept."""
    if fmt == "JPEG" and picture.mode == "RGBA":
        flat = Image.new("RGB", picture.size, (255, 255, 255))
        flat.paste(picture, mask=picture.getchannel("A"))
        picture = flat
    else:
        picture = picture.copy()
    # Encoders read EXIF and XMP from info, so empty it on this private copy.
    picture.info.clear()
    options: dict = {"icc_profile": icc} if icc else {}
    if fmt in ("JPEG", "WEBP"):
        options["quality"] = quality
    out = io.BytesIO()
    picture.save(out, format=fmt, **options)
    if out.tell() > MAX_FILE_BYTES:
        raise ValueError(f"The result is larger than {MAX_FILE_BYTES} bytes.")
    return out.getvalue(), picture.mode


def image(input: ImageIn) -> ImageOut:
    operation = input.operation
    source, size = _open(input.file)
    read_format = source.format or ""
    frames = getattr(source, "n_frames", 1)
    if operation == "info":
        return ImageOut(
            width=source.width,
            height=source.height,
            format=read_format,
            mode=source.mode,
            orientation=_orientation(source),
            frames=frames,
            sizeBytes=size,
        )
    if operation == "convert" and not input.format:
        raise ValueError("convert needs a format: png, jpeg or webp.")
    icc = source.info.get("icc_profile")
    picture = _load(source)
    if operation == "resize":
        picture = _resize(picture, input.width, input.height, input.fit or "contain", input.upscale)
    elif operation == "crop":
        picture = _crop(picture, input.left, input.top, input.width, input.height)
    elif operation == "rotate":
        picture = _rotate(picture, input.angle, input.flip)
    elif operation == "blur":
        picture = picture.filter(ImageFilter.GaussianBlur(input.radius))
    elif operation == "border":
        picture = _border(picture, input.borderWidth, input.borderColor)
    fmt = WRITE_FORMATS[input.format] if input.format else ("JPEG" if read_format == "HEIF" else read_format)
    data, mode = _write(picture, fmt, input.quality, icc)
    return ImageOut(
        width=picture.width,
        height=picture.height,
        format=fmt,
        mode=mode,
        frames=frames,
        sizeBytes=len(data),
        file=base64.b64encode(data).decode("ascii"),
    )
