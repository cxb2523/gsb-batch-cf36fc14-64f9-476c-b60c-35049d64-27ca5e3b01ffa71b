// TileImage 离线测试:不依赖任何外部图片,全部夹具用 WIC 现场编码生成。
// 覆盖:EXIF 方向 6/8 转正后再裁切、越界方向按 1 处理、首张损坏取下一张、
// 文件替换后按「大小 + 修改时间」使缓存失效、缓存上限淘汰旧位图。
#include <windows.h>
#include <wincodec.h>
#include <shlwapi.h>
#include <objbase.h>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
#include "TileImage.h"

using tile_image::Cache;

// 测试用独立缓存实例:每个用例从零开始,不碰进程级单例。
struct TestCache : Cache {};

static void Require(bool ok, const char* msg)
{
    if (!ok) throw std::runtime_error(msg);
}

// ---------------------------------------------------------------- 测试夹具

// 左半红、右半蓝的横向图(24bppBGR / 32bppBGRA 通用)。
static BYTE PatternB(UINT x, UINT /*w*/) { return (x % 16 < 8) ? 0 : 255; }   // B
static BYTE PatternG() { return 0; }                                            // G
static BYTE PatternR(UINT x, UINT /*w*/) { return (x % 16 < 8) ? 255 : 0; }   // R

static IWICImagingFactory* g_factory = nullptr;
static constexpr UINT kSrcW = 16;
static constexpr UINT kSrcH = 8;
static constexpr UINT kTile = 32;

struct Pixel {
    BYTE b, g, r, a;
    bool operator==(const Pixel& other) const
    {
        return b == other.b && g == other.g && r == other.r && a == other.a;
    }
};

static IWICBitmap* CreatePatternBitmap()
{
    IWICBitmap* bitmap = nullptr;
    HRESULT hr = g_factory->CreateBitmap(kSrcW, kSrcH, GUID_WICPixelFormat32bppBGRA,
                                         WICBitmapCacheOnDemand, &bitmap);
    Require(SUCCEEDED(hr), "CreateBitmap failed");
    BYTE buffer[kSrcW * kSrcH * 4];
    for (UINT y = 0; y < kSrcH; ++y)
        for (UINT x = 0; x < kSrcW; ++x)
        {
            BYTE* p = &buffer[(y * kSrcW + x) * 4];
            p[0] = PatternB(x, kSrcW);
            p[1] = PatternG();
            p[2] = PatternR(x, kSrcW);
            p[3] = 255;
        }
    WICRect lockRect{ 0, 0, static_cast<INT>(kSrcW), static_cast<INT>(kSrcH) };
    IWICBitmapLock* lock = nullptr;
    hr = bitmap->Lock(&lockRect, WICBitmapLockWrite, &lock);
    Require(SUCCEEDED(hr), "bitmap Lock failed");
    UINT stride = 0;
    hr = lock->GetStride(&stride);
    if (SUCCEEDED(hr))
    {
        UINT cb = stride * kSrcH;
        BYTE* dst = nullptr;
        hr = lock->GetDataPointer(&cb, &dst);
        if (SUCCEEDED(hr))
        {
            for (UINT y = 0; y < kSrcH; ++y)
                memcpy(dst + y * stride, buffer + y * kSrcW * 4, kSrcW * 4);
        }
    }
    lock->Release();
    Require(SUCCEEDED(hr), "bitmap lock data failed");
    return bitmap;
}

static void EncodeToFile(IWICBitmapSource* source, REFGUID container, const wchar_t* path)
{
    IWICBitmapEncoder* encoder = nullptr;
    IWICBitmapFrameEncode* frame = nullptr;
    IPropertyBag2* options = nullptr;
    HRESULT hr = g_factory->CreateEncoder(container, nullptr, &encoder);
    Require(SUCCEEDED(hr), "CreateEncoder failed");
    IWICStream* stream = nullptr;
    hr = g_factory->CreateStream(&stream);
    Require(SUCCEEDED(hr), "CreateStream failed");
    hr = stream->InitializeFromFilename(path, GENERIC_WRITE);
    Require(SUCCEEDED(hr), "stream InitializeFromFilename failed");
    hr = encoder->Initialize(stream, WICBitmapEncoderNoCache);
    Require(SUCCEEDED(hr), "encoder Initialize failed");
    hr = encoder->CreateNewFrame(&frame, &options);
    Require(SUCCEEDED(hr), "CreateNewFrame failed");
    hr = frame->Initialize(options);
    Require(SUCCEEDED(hr), "frame Initialize failed");
    WICPixelFormatGUID wanted = GUID_WICPixelFormat32bppBGRA;
    WICPixelFormatGUID actual = wanted;
    hr = frame->SetPixelFormat(&actual);
    Require(SUCCEEDED(hr), "SetPixelFormat failed");
    hr = frame->WriteSource(source, nullptr);
    Require(SUCCEEDED(hr), "WriteSource failed");
    hr = frame->Commit();
    Require(SUCCEEDED(hr), "frame Commit failed");
    hr = encoder->Commit();
    Require(SUCCEEDED(hr), "encoder Commit failed");
    options->Release();
    frame->Release();
    encoder->Release();
    stream->Release();
}

// 在已编码的 JPEG(SOI FFD8 开头)之后插入一个最小 EXIF APP1 段,
// 只含 1 个 IFD 条目:Orientation(0x0112)= orientation。
static void InjectJpegExifOrientation(const wchar_t* path, USHORT orientation)
{
    HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, nullptr,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    Require(h != INVALID_HANDLE_VALUE, "open jpeg for EXIF inject failed");
    LARGE_INTEGER size;
    Require(GetFileSizeEx(h, &size) && size.QuadPart > 2, "jpeg too small");
    std::vector<BYTE> jpeg(static_cast<size_t>(size.QuadPart));
    DWORD read = 0;
    Require(ReadFile(h, jpeg.data(), static_cast<DWORD>(jpeg.size()), &read, nullptr) &&
            read == jpeg.size(), "read jpeg failed");
    CloseHandle(h);
    Require(jpeg[0] == 0xFF && jpeg[1] == 0xD8, "not a JPEG SOI");

    // 小端 TIFF 块:头(8)+ 条目数(2)+ 1 条目(12)+ 下一个 IFD 偏移(4)= 26
    BYTE tiff[26] = {};
    tiff[0] = 'I'; tiff[1] = 'I';            // 小端
    tiff[2] = 0x2A; tiff[3] = 0x00;           // TIFF 魔数 42
    tiff[4] = 8; tiff[5] = 0; tiff[6] = 0; tiff[7] = 0;  // IFD0 偏移 = 8
    tiff[8] = 1; tiff[9] = 0;                 // 1 个条目
    tiff[10] = 0x12; tiff[11] = 0x01;         // tag 274 = Orientation
    tiff[12] = 3; tiff[13] = 0;              // SHORT
    tiff[14] = 1; tiff[15] = 0; tiff[16] = 0; tiff[17] = 0;  // count = 1
    tiff[18] = static_cast<BYTE>(orientation & 0xFF);
    tiff[19] = static_cast<BYTE>(orientation >> 8);
    // tiff[20..25] 保持 0:next IFD offset = 无

    const WORD tiffBytes = sizeof(tiff);
    // APP1 段长度字段覆盖:2(长度自身)+ 6("Exif\0\0")+ TIFF 数据
    const WORD segmentLength = static_cast<WORD>(2 + 6 + tiffBytes);
    std::vector<BYTE> out;
    out.reserve(jpeg.size() + 4 + segmentLength);
    out.push_back(0xFF); out.push_back(0xD8);              // SOI
    out.push_back(0xFF); out.push_back(0xE1);             // APP1
    out.push_back(static_cast<BYTE>(segmentLength >> 8));
    out.push_back(static_cast<BYTE>(segmentLength & 0xFF));
    const char exifHeader[6] = { 'E', 'x', 'i', 'f', 0, 0 };
    out.insert(out.end(), exifHeader, exifHeader + 6);
    out.insert(out.end(), tiff, tiff + tiffBytes);
    out.insert(out.end(), jpeg.begin() + 2, jpeg.end());   // 原 JPEG 去掉 SOI 后的部分

    h = CreateFileW(path, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                    FILE_ATTRIBUTE_NORMAL, nullptr);
    Require(h != INVALID_HANDLE_VALUE, "rewrite jpeg failed");
    DWORD written = 0;
    Require(WriteFile(h, out.data(), static_cast<DWORD>(out.size()), &written, nullptr) &&
            written == out.size(), "write jpeg failed");
    CloseHandle(h);
}

// 读回磁贴位图的像素(本项目输出恒为 top-down 32bpp BGRA)。
static std::vector<Pixel> ReadPixels(HBITMAP hbmp, UINT w, UINT h)
{
    std::vector<Pixel> pixels(static_cast<size_t>(w) * h);
    BITMAPINFO bmi = {};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = static_cast<LONG>(w);
    bmi.bmiHeader.biHeight = -static_cast<LONG>(h);
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    HDC dc = GetDC(nullptr);
    const int got = GetDIBits(dc, hbmp, 0, h, pixels.data(), &bmi, DIB_RGB_COLORS);
    ReleaseDC(nullptr, dc);
    Require(got > 0, "GetDIBits failed");
    return pixels;
}

static bool IsReddish(const Pixel& p) { return p.r > 150 && p.b < 100; }
static bool IsBlueish(const Pixel& p) { return p.b > 150 && p.r < 100; }

struct TempDir
{
    std::wstring path;
    explicit TempDir(const wchar_t* tag)
    {
        wchar_t base[MAX_PATH];
        GetTempPathW(MAX_PATH, base);
        path = base;
        path += L"TileImageTests_";
        path += tag;
        path += L"_";
        path += std::to_wstring(GetCurrentProcessId());
        CreateDirectoryW(path.c_str(), nullptr);  // 已存在也无所谓
    }
    ~TempDir()
    {
        std::wstring pattern = path + L"\\*";
        WIN32_FIND_DATAW fd;
        HANDLE h = FindFirstFileW(pattern.c_str(), &fd);
        if (h != INVALID_HANDLE_VALUE)
        {
            do
            {
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
                std::wstring f = path + L"\\" + fd.cFileName;
                DeleteFileW(f.c_str());
            } while (FindNextFileW(h, &fd));
            FindClose(h);
        }
        RemoveDirectoryW(path.c_str());
    }
    std::wstring File(const wchar_t* name) const { return path + L"\\" + name; }
};

static void WritePatternJpeg(const wchar_t* path, USHORT orientation)
{
    IWICBitmap* bitmap = CreatePatternBitmap();
    EncodeToFile(bitmap, GUID_ContainerFormatJpeg, path);
    bitmap->Release();
    InjectJpegExifOrientation(path, orientation);
}

static void WritePatternPng(const wchar_t* path)
{
    IWICBitmap* bitmap = CreatePatternBitmap();
    EncodeToFile(bitmap, GUID_ContainerFormatPng, path);
    bitmap->Release();
}

static void WritePatternBmp(const wchar_t* path)
{
    IWICBitmap* bitmap = CreatePatternBitmap();
    EncodeToFile(bitmap, GUID_ContainerFormatBmp, path);
    bitmap->Release();
}

static USHORT ReadOrientationBack(const wchar_t* path)
{
    IWICBitmapDecoder* decoder = nullptr;
    IWICBitmapFrameDecode* frame = nullptr;
    HRESULT hr = g_factory->CreateDecoderFromFilename(path, nullptr, GENERIC_READ,
                                                      WICDecodeMetadataCacheOnDemand, &decoder);
    Require(SUCCEEDED(hr), "decoder for orientation read failed");
    hr = decoder->GetFrame(0, &frame);
    Require(SUCCEEDED(hr), "frame for orientation read failed");
    const USHORT o = tile_image::ReadExifOrientation(frame);
    frame->Release();
    decoder->Release();
    return o;
}

// ---------------------------------------------------------------- 测试用例

// 方向 6:手机竖拍最常见的方向标记(顺时针 90° 转正)。原图左半(红区)
// 顺时针转 90° 后落在画面上方,原图右半(蓝区)落在画面下方。
static void TestOrientation6()
{
    TempDir dir(L"o6");
    const std::wstring path = dir.File(L"phone6.jpg");
    WritePatternJpeg(path.c_str(), 6);
    Require(ReadOrientationBack(path.c_str()) == 6, "orientation 6 marker not read back");

    TestCache cache;
    HBITMAP hbmp = cache.Get(path.c_str(), kTile, kTile);
    Require(hbmp != nullptr, "orientation 6 decode failed");
    const auto px = ReadPixels(hbmp, kTile, kTile);
    // 只取离中间分界线足够远的内行:JPEG 在色块交界处有压缩混色,
    // 分界线附近的像素不可作为判据。
    const UINT topInner = kTile / 8;                 // 上半内部行
    const UINT bottomInner = kTile - 1 - kTile / 8;  // 下半内部行
    Require(IsReddish(px[0]) && IsReddish(px[topInner * kTile]),
            "orientation 6: top half should hold the original left (red) region");
    Require(IsBlueish(px[bottomInner * kTile]) && IsBlueish(px.back()),
            "orientation 6: bottom half should hold the original right (blue) region");
    DeleteObject(hbmp);
    std::cout << "PASS: EXIF orientation 6 upright then center-crop\n";
}

// 方向 8:逆时针 90° 转正,红蓝区域与方向 6 上下相反。
static void TestOrientation8()
{
    TempDir dir(L"o8");
    const std::wstring path = dir.File(L"phone8.jpg");
    WritePatternJpeg(path.c_str(), 8);
    Require(ReadOrientationBack(path.c_str()) == 8, "orientation 8 marker not read back");

    TestCache cache;
    HBITMAP hbmp = cache.Get(path.c_str(), kTile, kTile);
    Require(hbmp != nullptr, "orientation 8 decode failed");
    const auto px = ReadPixels(hbmp, kTile, kTile);
    const UINT topInner = kTile / 8;
    const UINT bottomInner = kTile - 1 - kTile / 8;
    Require(IsBlueish(px[0]) && IsBlueish(px[topInner * kTile]),
            "orientation 8: top half should hold the original right (blue) region");
    Require(IsReddish(px[bottomInner * kTile]) && IsReddish(px.back()),
            "orientation 8: bottom half should hold the original left (red) region");
    DeleteObject(hbmp);
    std::cout << "PASS: EXIF orientation 8 upright then center-crop\n";
}

// 方向 1–8 全部可解码,且 1/3/6/8 四种主方向的红区位置符合 EXIF 约定。
static void TestAllOrientations()
{
    TempDir dir(L"all");
    TestCache cache;
    for (USHORT o = 1; o <= 8; ++o)
    {
        const std::wstring path = dir.File((L"o" + std::to_wstring(o) + L".jpg").c_str());
        WritePatternJpeg(path.c_str(), o);
        Require(ReadOrientationBack(path.c_str()) == o, "orientation marker roundtrip failed");
        HBITMAP hbmp = cache.Get(path.c_str(), kTile, kTile);
        Require(hbmp != nullptr, "every standard orientation must decode");
        const auto px = ReadPixels(hbmp, kTile, kTile);
        const Pixel tl = px[0];
        if (o == 1 || o == 3)
        {
            // 1:左红在左;3 旋转 180° 后左红落在右侧
            Require(o == 1 ? IsReddish(tl) : IsBlueish(tl),
                    "orientation 1/3 horizontal placement wrong");
        }
        else if (o == 6)
        {
            Require(IsReddish(tl), "orientation 6 red should be on top");
        }
        else if (o == 8)
        {
            Require(IsBlueish(tl), "orientation 8 blue should be on top");
        }
        DeleteObject(hbmp);
    }
    std::cout << "PASS: orientations 1-8 all decode with expected geometry\n";
}

// 越界 / 缺失方向值一律按 1 处理,输出必须与无标记 JPEG 完全一致。
static void TestOutOfRangeOrientation()
{
    const USHORT bad[] = { 0, 9, 255 };
    for (USHORT badOrientation : bad)
    {
        TempDir dir(L"oor");
        const std::wstring badPath = dir.File(L"bad.jpg");
        WritePatternJpeg(badPath.c_str(), badOrientation);
        Require(ReadOrientationBack(badPath.c_str()) == 1,
                "out-of-range orientation must normalize to 1");

        const std::wstring plainPath = dir.File(L"plain.jpg");
        WritePatternJpeg(plainPath.c_str(), 1);

        TestCache cache;
        HBITMAP hbBad = cache.Get(badPath.c_str(), kTile, kTile);
        HBITMAP hbPlain = cache.Get(plainPath.c_str(), kTile, kTile);
        Require(hbBad && hbPlain, "normalized orientation must still decode");
        const auto a = ReadPixels(hbBad, kTile, kTile);
        const auto b = ReadPixels(hbPlain, kTile, kTile);
        Require(a == b, "out-of-range orientation output must match orientation 1");
        DeleteObject(hbBad);
        DeleteObject(hbPlain);
    }
    std::cout << "PASS: missing / out-of-range orientation treated as 1\n";
}

// PNG/BMP 没有方向标记:按原方向处理,等同于方向 1。
static void TestPngBmpNoMarker()
{
    TempDir dir(L"pb");
    const std::wstring png = dir.File(L"a.png");
    const std::wstring bmp = dir.File(L"b.bmp");
    const std::wstring jpg = dir.File(L"c.jpg");
    WritePatternPng(png.c_str());
    WritePatternBmp(bmp.c_str());
    WritePatternJpeg(jpg.c_str(), 1);

    TestCache cache;
    for (const auto& p : { png, bmp, jpg })
        Require(ReadOrientationBack(p.c_str()) == 1, "PNG/BMP without marker reads as 1");
    HBITMAP hPng = cache.Get(png.c_str(), kTile, kTile);
    HBITMAP hBmp = cache.Get(bmp.c_str(), kTile, kTile);
    HBITMAP hJpg = cache.Get(jpg.c_str(), kTile, kTile);
    Require(hPng && hBmp && hJpg, "PNG/JPG/BMP all decode");
    const auto pxPng = ReadPixels(hPng, kTile, kTile);
    const auto pxBmp = ReadPixels(hBmp, kTile, kTile);
    Require(IsReddish(pxPng[0]) && IsReddish(pxBmp[0]),
            "PNG/BMP keep original orientation (red on the left)");
    DeleteObject(hPng);
    DeleteObject(hBmp);
    DeleteObject(hJpg);
    std::cout << "PASS: PNG/BMP without orientation marker handled as-is\n";
}

// 首张损坏时继续尝试下一张,全部失败才返回 nullptr。
static void TestFirstCorruptFallsThrough()
{
    TempDir dir(L"fc");
    const std::wstring corrupt = dir.File(L"a_corrupt.jpg");
    const std::wstring good = dir.File(L"b_good.jpg");
    const std::wstring ignored = dir.File(L"c_later.jpg");

    HANDLE h = CreateFileW(corrupt.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                           FILE_ATTRIBUTE_NORMAL, nullptr);
    Require(h != INVALID_HANDLE_VALUE, "create corrupt file failed");
    const BYTE garbage[32] = { 0xFF, 0xD8, 0xFF };
    DWORD written = 0;
    WriteFile(h, garbage, sizeof(garbage), &written, nullptr);
    CloseHandle(h);
    WritePatternJpeg(good.c_str(), 1);
    WritePatternPng(ignored.c_str());

    TestCache cache;
    HBITMAP hbmp = tile_image::LoadFirstTileBitmap(dir.path.c_str(), kTile, kTile, cache);
    Require(hbmp != nullptr, "corrupt first image must not force the placeholder");
    const auto px = ReadPixels(hbmp, kTile, kTile);
    Require(IsReddish(px[0]), "the second (decodable) image should be used");
    DeleteObject(hbmp);

    // 全部损坏:返回 nullptr,交给调用方的占位图,不抛异常。
    DeleteFileW(good.c_str());
    DeleteFileW(ignored.c_str());
    HBITMAP none = tile_image::LoadFirstTileBitmap(dir.path.c_str(), kTile, kTile, cache);
    Require(none == nullptr, "all-corrupt folder must report failure to the caller");

    // 目录不存在也安全失败。
    Require(tile_image::LoadFirstTileBitmap(L"C:\\no\\such\\TileImage\\dir",
                                            kTile, kTile, cache) == nullptr,
            "missing avatar dir must fail safely");
    std::cout << "PASS: corrupt first candidate skipped, all-fail returns null safely\n";
}

// 按文件名顺序取第一张可解码图。
static void TestFilenameOrder()
{
    TempDir dir(L"ord");
    const std::wstring first = dir.File(L"aaa.jpg");
    const std::wstring second = dir.File(L"bbb.png");
    WritePatternPng(second.c_str());
    WritePatternJpeg(first.c_str(), 6);  // 方向 6 转正后:红在上

    TestCache cache;
    HBITMAP hbmp = tile_image::LoadFirstTileBitmap(dir.path.c_str(), kTile, kTile, cache);
    Require(hbmp != nullptr, "ordered load failed");
    const auto px = ReadPixels(hbmp, kTile, kTile);
    Require(IsReddish(px[0]), "first file by name must win even with rotation");
    DeleteObject(hbmp);
    std::cout << "PASS: candidates selected in filename order\n";
}

// 文件被替换后,按大小 + 修改时间判定,下一次取头像必须反映新内容。
static void TestCacheInvalidationOnReplace()
{
    TempDir dir(L"rep");
    const std::wstring path = dir.File(L"avatar.jpg");
    WritePatternJpeg(path.c_str(), 1);

    TestCache cache;
    HBITMAP first = cache.Get(path.c_str(), kTile, kTile);
    Require(first && cache.EntryCountForTest() == 1, "first decode populates the cache");
    const auto pxFirst = ReadPixels(first, kTile, kTile);
    Require(IsReddish(pxFirst[0]), "fixture sanity: red on the left");
    DeleteObject(first);

    // 同路径再取一次:命中缓存,位图内容一致。
    HBITMAP again = cache.Get(path.c_str(), kTile, kTile);
    Require(again, "cache hit should still return a bitmap");
    const auto pxAgain = ReadPixels(again, kTile, kTile);
    Require(pxAgain == pxFirst, "unchanged file must reuse cached pixels");
    DeleteObject(again);

    // 替换为方向 6 的同尺寸新内容(字节大小不同),并把修改时间推到未来,
    // 保证即使文件系统时间戳粒度较粗也能被判为变化。
    WritePatternJpeg(path.c_str(), 6);
    FILETIME ft;
    SYSTEMTIME st;
    GetSystemTime(&st);
    st.wYear += 1;
    SystemTimeToFileTime(&st, &ft);
    HANDLE hFile = CreateFileW(path.c_str(), FILE_WRITE_ATTRIBUTES, FILE_SHARE_READ,
                               nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    Require(hFile != INVALID_HANDLE_VALUE && SetFileTime(hFile, nullptr, nullptr, &ft),
            "set mtime failed");
    CloseHandle(hFile);

    HBITMAP replaced = cache.Get(path.c_str(), kTile, kTile);
    Require(replaced, "replaced file must decode again");
    const auto pxNew = ReadPixels(replaced, kTile, kTile);
    Require(IsReddish(pxNew[0]) &&
            IsBlueish(pxNew[(kTile - 1 - kTile / 8) * kTile]),
            "replaced file content must be reflected (now orientation 6: red on top)");
    Require(cache.EntryCountForTest() == 1, "replacement must not grow the cache");
    DeleteObject(replaced);
    std::cout << "PASS: file replacement invalidates the cached decode\n";
}

// 有效文件被换成损坏内容:重新解码失败后必须移除该路径的陈旧缓存条目,
// 而不是一直返回换图前的旧位图;文件恢复后下一次取头像又能成功。
static void TestCorruptReplacementDropsStaleEntry()
{
    TempDir dir(L"crp");
    const std::wstring path = dir.File(L"avatar.jpg");
    WritePatternJpeg(path.c_str(), 1);

    TestCache cache;
    HBITMAP good = cache.Get(path.c_str(), kTile, kTile);
    Require(good && cache.HasEntryForTest(path.c_str()), "valid file should be cached");
    DeleteObject(good);

    HANDLE h = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                           FILE_ATTRIBUTE_NORMAL, nullptr);
    Require(h != INVALID_HANDLE_VALUE, "truncate avatar failed");
    const BYTE garbage[24] = { 0xFF, 0xD8, 0xFF };
    DWORD written = 0;
    WriteFile(h, garbage, sizeof(garbage), &written, nullptr);
    CloseHandle(h);

    HBITMAP failed = cache.Get(path.c_str(), kTile, kTile);
    Require(failed == nullptr, "corrupt replacement must not decode");
    Require(!cache.HasEntryForTest(path.c_str()),
            "stale entry for the now-corrupt file must be dropped");
    Require(cache.EntryCountForTest() == 0, "no orphan cache entries after failed re-decode");

    // 再取一次仍然失败(每次重试,而不是悄悄复活旧位图)。
    Require(cache.Get(path.c_str(), kTile, kTile) == nullptr,
            "corrupt file must keep failing until restored");

    // 文件恢复为可解码内容后,下一次调用立即成功并重新入缓存。
    WritePatternJpeg(path.c_str(), 8);
    HBITMAP restored = cache.Get(path.c_str(), kTile, kTile);
    Require(restored && cache.HasEntryForTest(path.c_str()),
            "restored file must decode and re-enter the cache");
    const auto px = ReadPixels(restored, kTile, kTile);
    Require(IsBlueish(px[0]), "restored content should be the new orientation 8 image (blue on top)");
    DeleteObject(restored);
    std::cout << "PASS: corrupt replacement evicts stale cache, restore recovers\n";
}

// 缓存有上限:超出 kMaxEntries 后淘汰最久未用条目并释放像素内存。
static void TestCacheCapAndEviction()
{
    TempDir dir(L"cap");
    TestCache cache;
    const size_t cap = Cache::kMaxEntries;
    std::vector<std::wstring> paths;
    for (size_t i = 0; i < cap + 2; ++i)
    {
        std::wstring p = dir.File((L"img" + std::to_wstring(i) + L".png").c_str());
        WritePatternPng(p.c_str());
        paths.push_back(p);
        HBITMAP hbmp = cache.Get(p.c_str(), kTile, kTile);
        Require(hbmp, "cache fill decode failed");
        DeleteObject(hbmp);
    }
    Require(cache.EntryCountForTest() == cap, "cache must respect its entry cap");
    Require(!cache.HasEntryForTest(paths.front().c_str()),
            "least recently used entry must be evicted");
    Require(cache.HasEntryForTest(paths.back().c_str()),
            "newest entry must be retained");

    // LRU 触碰:访问最老的幸存条目后,再插入新文件时被淘汰的是另一个旧条目。
    HBITMAP touched = cache.Get(paths[2].c_str(), kTile, kTile);
    Require(touched, "touch existing entry failed");
    DeleteObject(touched);
    const std::wstring extra = dir.File(L"extra.png");
    WritePatternPng(extra.c_str());
    HBITMAP hbmp = cache.Get(extra.c_str(), kTile, kTile);
    Require(hbmp, "post-touch insert failed");
    DeleteObject(hbmp);
    Require(cache.HasEntryForTest(paths[2].c_str()),
            "recently touched entry must survive eviction");
    Require(cache.EntryCountForTest() == cap, "entry count stays at the cap");
    std::cout << "PASS: cache cap evicts oldest bitmaps and honors LRU order\n";
}

// 每次返回的都是独立 HBITMAP,调用方 DeleteObject 不影响缓存。
static void TestReturnedBitmapsAreIndependent()
{
    TempDir dir(L"ind");
    const std::wstring path = dir.File(L"x.png");
    WritePatternPng(path.c_str());
    TestCache cache;
    HBITMAP a = cache.Get(path.c_str(), kTile, kTile);
    HBITMAP b = cache.Get(path.c_str(), kTile, kTile);
    Require(a && b && a != b, "each call must hand out an independent bitmap");
    DeleteObject(a);
    HBITMAP c = cache.Get(path.c_str(), kTile, kTile);
    Require(c, "deleting a returned bitmap must not corrupt the cache");
    const auto px = ReadPixels(c, kTile, kTile);
    Require(IsReddish(px[0]), "cached pixels remain valid after caller frees its copy");
    DeleteObject(b);
    DeleteObject(c);
    std::cout << "PASS: returned HBITMAPs are independent of the cache\n";
}

int main()
{
    try
    {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        Require(SUCCEEDED(hr), "CoInitializeEx failed");
        hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                              IID_PPV_ARGS(&g_factory));
        Require(SUCCEEDED(hr), "WIC factory creation failed");

        TestOrientation6();
        TestOrientation8();
        TestAllOrientations();
        TestOutOfRangeOrientation();
        TestPngBmpNoMarker();
        TestFirstCorruptFallsThrough();
        TestFilenameOrder();
        TestCacheInvalidationOnReplace();
        TestCorruptReplacementDropsStaleEntry();
        TestCacheCapAndEviction();
        TestReturnedBitmapsAreIndependent();

        g_factory->Release();
        CoUninitialize();
        std::cout << "PASS: all TileImage tests\n";
        return 0;
    }
    catch (const std::exception& e)
    {
        std::cerr << "FAIL: " << e.what() << '\n';
        return 1;
    }
}
