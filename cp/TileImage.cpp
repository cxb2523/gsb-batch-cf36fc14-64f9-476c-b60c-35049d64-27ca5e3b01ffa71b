#include "TileImage.h"

#include <shlwapi.h>
#include <algorithm>
#include <iterator>
#include <memory>
#include <vector>

namespace tile_image {

namespace {

// EXIF 方向 1–8 对应的 WIC 变换。实测确认 WIC Rotate90 是顺时针 90°
// (左上角像素转到右上角),与常规命名一致,正好对上 EXIF 的旋转语义:
//   1: 原样        2: 水平镜像    3: 旋转 180°        4: 垂直镜像
//   5: 顺时针90°+水平  6: 顺时针90°  7: 逆时针90°+水平  8: 逆时针90°
WICBitmapTransformOptions kTransforms[8] = {
    WICBitmapTransformRotate0,
    WICBitmapTransformFlipHorizontal,
    WICBitmapTransformRotate180,
    WICBitmapTransformFlipVertical,
    static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal),
    WICBitmapTransformRotate90,
    static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal),
    WICBitmapTransformRotate270,
};

// EXIF 方向 5–8 会交换宽高。
bool SwapsDimensions(USHORT orientation)
{
    return orientation >= 5 && orientation <= 8;
}

USHORT NormalizeOrientation(USHORT raw)
{
    // 标准只认 1–8,越界一律按 1(不旋转)。
    return (raw >= 1 && raw <= 8) ? raw : 1;
}

}  // namespace

USHORT ReadExifOrientation(IWICBitmapFrameDecode* frame)
{
    if (!frame)
        return 1;

    IWICMetadataQueryReader* reader = nullptr;
    HRESULT hr = frame->GetMetadataQueryReader(&reader);
    if (FAILED(hr) || !reader)
        return 1;  // PNG/BMP 等没有方向标记时按原方向处理

    PROPVARIANT value;
    PropVariantInit(&value);
    USHORT orientation = 1;
    // JPEG/TIFF 的 EXIF 与 PNG 的 eXIf 块路径不同,逐一尝试。
    hr = reader->GetMetadataByName(L"/app1/ifd/{ushort=274}", &value);
    if (FAILED(hr))
    {
        PropVariantClear(&value);
        hr = reader->GetMetadataByName(L"/ifd/{ushort=274}", &value);
    }
    if (FAILED(hr))
    {
        PropVariantClear(&value);
        hr = reader->GetMetadataByName(L"/xmp/tiff:Orientation", &value);
    }
    if (SUCCEEDED(hr))
    {
        USHORT raw = 0;
        bool valid = false;
        switch (value.vt)
        {
        case VT_UI2: raw = value.uiVal; valid = true; break;
        case VT_UI4: if (value.ulVal <= 0xFFFF) { raw = static_cast<USHORT>(value.ulVal); valid = true; } break;
        case VT_I2:  if (value.iVal >= 0) { raw = static_cast<USHORT>(value.iVal); valid = true; } break;
        case VT_I4:  if (value.lVal >= 0 && value.lVal <= 0xFFFF) { raw = static_cast<USHORT>(value.lVal); valid = true; } break;
        default: break;  // 字段损坏:按缺失处理
        }
        if (valid)
            orientation = NormalizeOrientation(raw);
    }
    PropVariantClear(&value);
    reader->Release();
    return orientation;
}

HBITMAP DecodeTileBitmap(IWICImagingFactory* factory, const wchar_t* path,
                         UINT targetW, UINT targetH)
{
    if (!factory || !path || targetW == 0 || targetH == 0)
        return nullptr;

    IWICBitmapDecoder* decoder = nullptr;
    IWICBitmapFrameDecode* frame = nullptr;
    IWICBitmapFlipRotator* rotator = nullptr;
    IWICBitmapClipper* clipper = nullptr;
    IWICBitmapScaler* scaler = nullptr;
    IWICFormatConverter* converter = nullptr;
    HBITMAP hbmp = nullptr;

    HRESULT hr = factory->CreateDecoderFromFilename(path, nullptr, GENERIC_READ,
                                                    WICDecodeMetadataCacheOnDemand, &decoder);
    if (SUCCEEDED(hr))
        hr = decoder->GetFrame(0, &frame);

    // 第一步:按 EXIF 方向先转正(必须在裁切之前)。
    IWICBitmapSource* oriented = nullptr;
    UINT srcW = 0, srcH = 0;
    if (SUCCEEDED(hr))
        hr = frame->GetSize(&srcW, &srcH);
    USHORT orientation = 1;
    if (SUCCEEDED(hr))
    {
        orientation = ReadExifOrientation(frame);
        if (orientation == 1)
        {
            oriented = frame;
            oriented->AddRef();
        }
        else
        {
            hr = factory->CreateBitmapFlipRotator(&rotator);
            if (SUCCEEDED(hr))
                hr = rotator->Initialize(frame, kTransforms[orientation - 1]);
            if (SUCCEEDED(hr))
            {
                oriented = rotator;
                oriented->AddRef();
                if (SwapsDimensions(orientation))
                    std::swap(srcW, srcH);  // 旋转 90°/270° 后宽高交换
            }
        }
    }

    // 第二步:按短边取中间正方形(旋转之后再裁,竖拍图才不会裁错区域)。
    if (SUCCEEDED(hr))
        hr = factory->CreateBitmapClipper(&clipper);
    if (SUCCEEDED(hr))
    {
        const UINT side = (srcW < srcH) ? srcW : srcH;
        WICRect rc = { static_cast<INT>((srcW - side) / 2),
                       static_cast<INT>((srcH - side) / 2),
                       static_cast<INT>(side), static_cast<INT>(side) };
        hr = clipper->Initialize(oriented, &rc);
    }

    // 第三步:缩放到目标尺寸。
    if (SUCCEEDED(hr))
        hr = factory->CreateBitmapScaler(&scaler);
    if (SUCCEEDED(hr))
        hr = scaler->Initialize(clipper, targetW, targetH, WICBitmapInterpolationModeFant);
    if (SUCCEEDED(hr))
        hr = factory->CreateFormatConverter(&converter);
    if (SUCCEEDED(hr))
        hr = converter->Initialize(scaler, GUID_WICPixelFormat32bppPBGRA,
                                   WICBitmapDitherTypeNone, nullptr, 0.0,
                                   WICBitmapPaletteTypeCustom);
    if (SUCCEEDED(hr))
    {
        BITMAPINFO bmi = {};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = static_cast<LONG>(targetW);
        bmi.bmiHeader.biHeight = -static_cast<LONG>(targetH);  // 负高 = 自上而下
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        void* bits = nullptr;
        HBITMAP dib = CreateDIBSection(nullptr, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
        if (dib && bits)
        {
            const UINT stride = targetW * 4;
            const UINT cbBuffer = stride * targetH;
            hr = converter->CopyPixels(nullptr, stride, cbBuffer, static_cast<BYTE*>(bits));
            if (SUCCEEDED(hr))
                hbmp = dib;
            else
                DeleteObject(dib);
        }
        else
        {
            hr = E_OUTOFMEMORY;
        }
    }

    if (oriented) oriented->Release();
    if (converter) converter->Release();
    if (scaler) scaler->Release();
    if (clipper) clipper->Release();
    if (rotator) rotator->Release();
    if (frame) frame->Release();
    if (decoder) decoder->Release();
    return hbmp;
}

HBITMAP Cache::BuildBitmap(const Entry& entry) const
{
    BITMAPINFO bmi = {};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = static_cast<LONG>(entry.sig.width);
    bmi.bmiHeader.biHeight = -static_cast<LONG>(entry.sig.height);
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    void* bits = nullptr;
    HBITMAP dib = CreateDIBSection(nullptr, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (dib && bits)
        memcpy(bits, entry.pixels.get(), entry.pixelBytes);
    else if (dib)
        DeleteObject(dib);
    return dib && bits ? dib : nullptr;
}

HBITMAP Cache::Get(const wchar_t* path, UINT targetW, UINT targetH)
{
    if (!path)
        return nullptr;
    const size_t pathLen = wcslen(path);

    // 取文件签名(大小 + 修改时间),文件不存在直接失败。
    WIN32_FILE_ATTRIBUTE_DATA fad = {};
    if (!GetFileAttributesExW(path, GetFileExInfoStandard, &fad))
        return nullptr;

    Signature key;
    key.size.LowPart = fad.nFileSizeLow;
    key.size.HighPart = fad.nFileSizeHigh;
    key.lastWrite = fad.ftLastWriteTime;
    key.width = targetW;
    key.height = targetH;

    auto samePath = [&](const Entry& e) {
        return e.path.size() == pathLen && _wcsicmp(e.path.c_str(), path) == 0;
    };

    EnterCriticalSection(&_cs);
    for (auto it = _entries.begin(); it != _entries.end(); ++it)
    {
        if (samePath(*it) &&
            it->sig.size.QuadPart == key.size.QuadPart &&
            CompareFileTime(&it->sig.lastWrite, &key.lastWrite) == 0 &&
            it->sig.width == key.width && it->sig.height == key.height)
        {
            // 命中:提到 LRU 末尾并复制一份新位图(调用方负责 DeleteObject)。
            Entry hit = std::move(*it);
            _entries.erase(it);
            _entries.push_back(std::move(hit));
            HBITMAP hbmp = BuildBitmap(_entries.back());
            LeaveCriticalSection(&_cs);
            return hbmp;
        }
    }
    LeaveCriticalSection(&_cs);

    // CP 跑在 LogonUI 进程,COM 一般已初始化;RPC_E_CHANGED_MODE 表示已按别的
    // 套间模型初始化,两种情况都不要反初始化,只有本次真正初始化成功才配对释放。
    const HRESULT hrInit = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    const bool needUninit = SUCCEEDED(hrInit);

    // 未命中:在锁外解码(WIC 调用可能较慢,避免阻塞其他磁贴)。
    IWICImagingFactory* factory = nullptr;
    HBITMAP result = nullptr;
    if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                   IID_PPV_ARGS(&factory))))
    {
        HBITMAP decoded = DecodeTileBitmap(factory, path, targetW, targetH);
        factory->Release();
        if (decoded)
        {
            // 把像素拷进缓存持有,调用方的 HBITMAP 与缓存互不影响。
            const UINT stride = targetW * 4;
            const size_t pixelBytes = static_cast<size_t>(stride) * targetH;
            auto pixels = std::make_unique<BYTE[]>(pixelBytes);
            BITMAPINFO bmi = {};
            bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
            bmi.bmiHeader.biWidth = static_cast<LONG>(targetW);
            bmi.bmiHeader.biHeight = -static_cast<LONG>(targetH);
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;
            HDC dc = GetDC(nullptr);
            const int got = GetDIBits(dc, decoded, 0, targetH, pixels.get(), &bmi, DIB_RGB_COLORS);
            ReleaseDC(nullptr, dc);
            DeleteObject(decoded);
            if (got != 0)
            {
                EnterCriticalSection(&_cs);
                for (auto it = _entries.begin(); it != _entries.end();)
                {
                    if (samePath(*it))
                        it = _entries.erase(it);  // 同路径旧签名条目让位,避免重复堆积
                    else
                        ++it;
                }
                Entry entry;
                entry.path = path;
                entry.sig = key;
                entry.pixelBytes = pixelBytes;
                entry.pixels = std::move(pixels);
                _entries.push_back(std::move(entry));
                while (_entries.size() > kMaxEntries)
                    _entries.erase(_entries.begin());  // 淘汰最久未用,释放旧位图像素
                result = BuildBitmap(_entries.back());
                LeaveCriticalSection(&_cs);
            }
        }
    }

    if (!result)
    {
        // 文件变化后重新解码失败:丢掉该路径的陈旧条目,让后续调用每次重试,
        // 也避免已损坏文件的旧位图长期占用缓存名额。
        EnterCriticalSection(&_cs);
        for (auto it = _entries.begin(); it != _entries.end();)
            it = samePath(*it) ? _entries.erase(it) : std::next(it);
        LeaveCriticalSection(&_cs);
    }
    if (needUninit)
        CoUninitialize();
    return result;  // 解码失败返回 nullptr,调用方继续尝试下一张候选图
}

bool Cache::HasEntryForTest(const wchar_t* path) const
{
    EnterCriticalSection(&_cs);
    bool found = false;
    for (const auto& e : _entries)
    {
        if (e.path.size() == wcslen(path) && _wcsicmp(e.path.c_str(), path) == 0)
        {
            found = true;
            break;
        }
    }
    LeaveCriticalSection(&_cs);
    return found;
}

size_t Cache::EntryCountForTest() const
{
    EnterCriticalSection(&_cs);
    const size_t n = _entries.size();
    LeaveCriticalSection(&_cs);
    return n;
}

void Cache::ClearForTest()
{
    EnterCriticalSection(&_cs);
    _entries.clear();
    LeaveCriticalSection(&_cs);
}

Cache& Cache::Instance()
{
    static Cache instance;
    return instance;
}

namespace {

struct ImageCandidate {
    std::wstring path;
};

// 收集目录下 png/jpg/jpeg/bmp,按文件名排序(不区分大小写)。
std::vector<ImageCandidate> EnumerateCandidates(const wchar_t* dir)
{
    std::vector<ImageCandidate> result;
    std::wstring pattern = dir;
    if (pattern.empty() || pattern.back() != L'\\')
        pattern.push_back(L'\\');
    pattern.push_back(L'*');

    WIN32_FIND_DATAW fd = {};
    HANDLE hFind = FindFirstFileW(pattern.c_str(), &fd);
    if (hFind == INVALID_HANDLE_VALUE)
        return result;
    do
    {
        if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)
            continue;
        PCWSTR ext = PathFindExtensionW(fd.cFileName);
        if (_wcsicmp(ext, L".png") == 0 || _wcsicmp(ext, L".jpg") == 0 ||
            _wcsicmp(ext, L".jpeg") == 0 || _wcsicmp(ext, L".bmp") == 0)
        {
            ImageCandidate c;
            c.path = dir;
            if (c.path.empty() || c.path.back() != L'\\')
                c.path.push_back(L'\\');
            c.path += fd.cFileName;
            result.push_back(std::move(c));
        }
    } while (FindNextFileW(hFind, &fd));
    FindClose(hFind);

    std::sort(result.begin(), result.end(), [](const ImageCandidate& a, const ImageCandidate& b) {
        return _wcsicmp(a.path.c_str(), b.path.c_str()) < 0;
    });
    return result;
}

}  // namespace

HBITMAP LoadFirstTileBitmap(const wchar_t* dir, UINT targetW, UINT targetH, Cache& cache)
{
    const auto candidates = EnumerateCandidates(dir);
    for (const auto& c : candidates)
    {
        // 某张解码失败(含方向字段损坏导致无法解码的极端情况)时继续下一张,
        // 而不是立刻退回纯蓝占位。
        HBITMAP hbmp = cache.Get(c.path.c_str(), targetW, targetH);
        if (hbmp)
            return hbmp;
    }
    return nullptr;
}

}  // namespace tile_image
