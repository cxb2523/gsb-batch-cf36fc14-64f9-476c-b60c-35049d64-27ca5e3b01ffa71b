#pragma once

#include <windows.h>
#include <wincodec.h>
#include <memory>
#include <string>
#include <vector>

// 锁屏磁贴头像加载:解码(PNG/JPG/BMP)→ 按 EXIF 方向转正 → 居中裁切正方形 →
// 缩放到目标尺寸。解码结果不做永久缓存:按「路径 + 文件大小 + 修改时间」判变,
// 文件被替换后下一次取头像自动重新解码;缓存条目设上限并释放旧位图。
namespace tile_image {

// EXIF 方向标准只认 1–8;标记缺失 / 读取失败 / 越界一律返回 1(不旋转)。
// PNG/BMP 通常没有方向标记,同样按 1 处理。
USHORT ReadExifOrientation(IWICBitmapFrameDecode* frame);

// 单张图片:先按 EXIF 方向旋转,再按短边居中裁切,最后缩放成 targetW×targetH。
// 旋转必须在裁切之前,否则竖拍图的裁切区域会错位。失败返回 nullptr。
HBITMAP DecodeTileBitmap(IWICImagingFactory* factory, const wchar_t* path,
                         UINT targetW, UINT targetH);

// 有上限的 LRU 缓存。线程安全,可跨磁贴 / 跨调用共享一个进程内实例。
class Cache {
public:
    static constexpr size_t kMaxEntries = 8;

    // 取单张图片对应的磁贴位图。命中缓存(路径 + 大小 + 修改时间一致)直接复用,
    // 否则重新解码;解码失败不缓存并返回 nullptr。返回的 HBITMAP 归调用方所有
    // (每次都新建一份),缓存内部只持有自己的像素副本。
    HBITMAP Get(const wchar_t* path, UINT targetW, UINT targetH);

    // 仅测试用:该路径当前是否有缓存条目。
    bool HasEntryForTest(const wchar_t* path) const;
    size_t EntryCountForTest() const;
    void ClearForTest();

    static Cache& Instance();

protected:
    // 测试需要独立实例(不能碰进程级单例);生产代码只通过 Instance() 使用。
    Cache() { InitializeCriticalSection(&_cs); }
    ~Cache() { DeleteCriticalSection(&_cs); }

private:
    Cache(const Cache&) = delete;
    Cache& operator=(const Cache&) = delete;

    struct Signature {
        LARGE_INTEGER size;       // 文件大小
        FILETIME lastWrite;       // 最后修改时间
        UINT width;               // 请求的目标尺寸也算缓存键的一部分
        UINT height;
    };
    struct Entry {
        std::wstring path;
        Signature sig;
        std::unique_ptr<BYTE[]> pixels;
        size_t pixelBytes = 0;
    };

    HBITMAP BuildBitmap(const Entry& entry) const;
    mutable CRITICAL_SECTION _cs;
    std::vector<Entry> _entries;  // 末尾为最近使用
};

// 枚举 dir 下 png/jpg/jpeg/bmp(文件名排序,不区分大小写),逐个尝试解码,
// 返回第一张可解码图片的新建 HBITMAP;某张解码失败 / 方向字段损坏都继续下一张。
// 全部失败(或目录不存在)返回 nullptr,由调用方回退占位图。
HBITMAP LoadFirstTileBitmap(const wchar_t* dir, UINT targetW, UINT targetH,
                            Cache& cache = Cache::Instance());

}  // namespace tile_image
