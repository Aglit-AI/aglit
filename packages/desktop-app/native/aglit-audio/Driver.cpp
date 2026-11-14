#include "LoopbackBuffer.hpp"

#include <aspl/Driver.hpp>
#include <CoreAudio/AudioServerPlugIn.h>

#include <cmath>
#include <cstring>
#include <memory>

namespace {
using aglit::audio::LoopbackBuffer;

class MicrophoneBridge final : public aspl::ControlRequestHandler, public aspl::IORequestHandler {
public:
    OSStatus OnStartIO() override {
        buffer_.Reset();
        return kAudioHardwareNoError;
    }

    void OnReadClientInput(const std::shared_ptr<aspl::Client>&,
        const std::shared_ptr<aspl::Stream>&, Float64, Float64 timestamp,
        void* bytes, UInt32 byteCount) override {
        std::memset(bytes, 0, byteCount);
        if (!Valid(timestamp, byteCount)) return;
        buffer_.Read(static_cast<uint64_t>(timestamp), static_cast<float*>(bytes), byteCount / 8);
    }

    void OnWriteMixedOutput(const std::shared_ptr<aspl::Stream>&,
        Float64, Float64 timestamp, const void* bytes, UInt32 byteCount) override {
        if (!Valid(timestamp, byteCount)) return;
        buffer_.Write(static_cast<uint64_t>(timestamp), static_cast<const float*>(bytes), byteCount / 8);
    }

private:
    static bool Valid(Float64 timestamp, UInt32 byteCount) {
        return std::isfinite(timestamp) && timestamp >= 0 &&
            timestamp <= 9007199254740991.0 - LoopbackBuffer::Capacity &&
            std::floor(timestamp) == timestamp && byteCount % 8 == 0 &&
            byteCount / 8 <= LoopbackBuffer::Capacity;
    }
    LoopbackBuffer buffer_;
};

std::shared_ptr<aspl::Driver> CreateDriver() {
    // No per-frame logging, file access, IPC, network, or physical device access.
    auto tracer = std::make_shared<aspl::Tracer>(aspl::Tracer::Mode::Noop);
    auto context = std::make_shared<aspl::Context>(tracer);
    aspl::DeviceParameters params;
    params.Name = "Aglit Microphone";
    params.Manufacturer = "Aglit AI";
    params.DeviceUID = "ai.aglit.audio.microphone";
    params.ModelUID = "ai.aglit.audio.loopback.v1";
    params.SampleRate = LoopbackBuffer::SampleRate;
    params.ChannelCount = LoopbackBuffer::Channels;
    params.CanBeDefaultForSystemSounds = false;
    auto device = std::make_shared<aspl::Device>(context, params);

    aspl::StreamParameters stream;
    stream.Format = {48000, kAudioFormatLinearPCM,
        kAudioFormatFlagIsFloat | kAudioFormatFlagsNativeEndian | kAudioFormatFlagIsPacked,
        8, 1, 8, 2, 32, 0};
    stream.Direction = aspl::Direction::Output;
    device->AddStreamAsync(stream);
    stream.Direction = aspl::Direction::Input;
    stream.Latency = LoopbackBuffer::Delay;
    device->AddStreamAsync(stream);

    auto bridge = std::make_shared<MicrophoneBridge>();
    device->SetControlHandler(bridge);
    device->SetIOHandler(bridge);
    auto plugin = std::make_shared<aspl::Plugin>(context);
    plugin->AddDevice(device);
    return std::make_shared<aspl::Driver>(context, plugin);
}
} // namespace

extern "C" __attribute__((visibility("default"))) void* AglitAudioEntryPoint(CFAllocatorRef, CFUUIDRef type) {
    if (!type || !CFEqual(type, kAudioServerPlugInTypeUUID)) return nullptr;
    static const auto driver = CreateDriver();
    return driver->GetReference();
}
