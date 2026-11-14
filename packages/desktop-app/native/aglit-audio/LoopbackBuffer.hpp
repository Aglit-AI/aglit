#pragma once

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>

namespace aglit::audio {

// Timestamp-addressed storage allows each recording client to read the same
// audio independently. Nothing is consumed by a reader; missing/old frames
// produce silence, including after the forwarding stream disconnects.
class LoopbackBuffer final {
public:
    static constexpr uint32_t Channels = 2;
    static constexpr uint32_t SampleRate = 48000;
    static constexpr uint32_t Capacity = 16384;
    static constexpr uint32_t Delay = 1024;
    static_assert(std::atomic<uint64_t>::is_always_lock_free);

    void Reset() noexcept {
        for (auto& slot : slots_) slot.timestamp.store(0);
    }

    void Write(uint64_t timestamp, const float* samples, uint32_t frames) noexcept {
        if (frames > Capacity) return;
        for (uint32_t frame = 0; frame < frames; ++frame) {
            float stereo[Channels];
            for (uint32_t c = 0; c < Channels; ++c) {
                const float value = samples[frame * Channels + c];
                stereo[c] = !std::isfinite(value) ? 0 : value < -1 ? -1 : value > 1 ? 1 : value;
            }
            uint64_t packed;
            std::memcpy(&packed, stereo, sizeof(packed));
            auto& slot = slots_[(timestamp + frame) % Capacity];
            // Sequentially consistent atomics make a concurrent overwrite
            // observable before/after the packed sample, without a C++ data race.
            slot.timestamp.store(0);
            slot.samples.store(packed);
            slot.timestamp.store(timestamp + frame + 1);
        }
    }

    void Read(uint64_t timestamp, float* samples, uint32_t frames) const noexcept {
        std::memset(samples, 0, static_cast<size_t>(frames) * Channels * sizeof(float));
        if (frames > Capacity) return;
        for (uint32_t frame = 0; frame < frames; ++frame) {
            if (timestamp + frame < Delay) continue;
            const uint64_t source = timestamp + frame - Delay;
            const auto& slot = slots_[source % Capacity];
            if (slot.timestamp.load() != source + 1) continue;
            const uint64_t packed = slot.samples.load();
            if (slot.timestamp.load() != source + 1) continue;
            std::memcpy(samples + frame * Channels, &packed, sizeof(packed));
        }
    }

private:
    struct Slot {
        std::atomic<uint64_t> timestamp{0};
        std::atomic<uint64_t> samples{0};
    };
    std::array<Slot, Capacity> slots_{};
};

} // namespace aglit::audio
