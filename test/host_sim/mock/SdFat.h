// SdFat ライブラリ (ソフトウェア SPI 設定) の模擬。PC のディレクトリを SD カードに見立てる
// 実機では SdFatConfig.h の SPI_DRIVER_SELECT を 2 にする (スケッチがコンパイル時に確かめる)
#pragma once
#include "Arduino.h"
#include <memory>

#define FILE_WRITE 1
#define SPI_DRIVER_SELECT 2
#define SHARED_SPI 0
#define SD_SCK_MHZ(m) ((uint32_t)(m) * 1000000UL)

extern bool g_sdCardPresent;      // カードが挿さっているか
extern std::string g_sdDir;       // SD に見立てたディレクトリ
extern int g_sdFlushCount;

class File32 : public Print {
  std::shared_ptr<FILE> f;
 public:
  File32() {}
  explicit File32(FILE *fp) : f(fp, [](FILE *p) { if (p) fclose(p); }) {}
  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *b, size_t n) override {
    if (!f || !g_sdCardPresent) { setWriteError(); return 0; }
    return fwrite(b, 1, n, f.get());
  }
  void flush() {
    if (f && g_sdCardPresent) { fflush(f.get()); g_sdFlushCount++; simAdvanceUs(20000); }
  }
  void close() { f.reset(); }
  explicit operator bool() const { return (bool)f; }
};

// ファイルを探すたびにルートディレクトリを先頭から読む (1 ブロック 16 エントリ、
// 読み込み 1 回約 1.5ms)。ファイル数に比例して遅くなる様子を再現する
int simSdFileCount();
inline void simSdDirScanCost() { simAdvanceUs((uint64_t)(simSdFileCount() / 16 + 1) * 1500); }

// ソフトウェア SPI。SD カードの状態確認 (CMD13) にだけ直接使う。カードがあれば R1 = 0x00、無ければ 0xFF
template <uint8_t MisoPin, uint8_t MosiPin, uint8_t SckPin>
class SoftSpiDriver {
 public:
  void begin() {}
  void send(uint8_t) {}
  uint8_t receive() { return g_sdCardPresent ? 0x00 : 0xFF; }
};
struct SdSpiConfig {
  template <class Spi>
  SdSpiConfig(uint8_t, uint8_t, uint32_t, Spi *) {}
};

class SdFat32 {
  bool mounted = false;
 public:
  bool begin(SdSpiConfig) {
    if (!g_sdCardPresent) { simAdvanceUs(2000000); mounted = false; return false; }  // 初期化タイムアウト約 2 秒
    simAdvanceUs(50000);
    mounted = true;
    return true;
  }
  bool exists(const char *name) {
    if (!mounted || !g_sdCardPresent) return false;
    simSdDirScanCost();
    std::string p = g_sdDir + "/" + name;
    FILE *fp = fopen(p.c_str(), "rb");
    if (fp) fclose(fp);
    return fp != nullptr;
  }
  File32 open(const char *name, int) {
    if (!mounted || !g_sdCardPresent) return File32();
    simSdDirScanCost();
    std::string p = g_sdDir + "/" + name;
    return File32(fopen(p.c_str(), "ab"));
  }
};

