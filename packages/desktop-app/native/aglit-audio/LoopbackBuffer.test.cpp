#include "LoopbackBuffer.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
#include <limits>
#include <thread>
#include <vector>

int main() {
    using aglit::audio::LoopbackBuffer;
    LoopbackBuffer buffer;
    float source[] = {0.25f, -0.5f, 0.75f, -0.25f};
    float first[4], second[4];
    buffer.Read(LoopbackBuffer::Delay, first, 2);
    for (float value : first) assert(value == 0);
    buffer.Write(0, source, 2);
    buffer.Read(LoopbackBuffer::Delay, first, 2);
    buffer.Read(LoopbackBuffer::Delay, second, 2);
    for (int i = 0; i < 4; ++i) assert(first[i] == source[i] && second[i] == source[i]);
    buffer.Read(LoopbackBuffer::Delay + 2, first, 2);
    for (float value : first) assert(value == 0);
    buffer.Write(LoopbackBuffer::Capacity, source, 2);
    buffer.Read(LoopbackBuffer::Delay, first, 2);
    for (float value : first) assert(value == 0);
    float invalid[] = {std::numeric_limits<float>::quiet_NaN(),
        std::numeric_limits<float>::infinity(), 2.0f, -2.0f};
    buffer.Write(50, invalid, 2);
    buffer.Read(50 + LoopbackBuffer::Delay, first, 2);
    assert(first[0] == 0 && first[1] == 0 && first[2] == 1 && first[3] == -1);
    buffer.Reset();
    buffer.Read(50 + LoopbackBuffer::Delay, first, 2);
    for (float value : first) assert(value == 0);
    // A reader may see silence during overwrite, but never another timestamp's
    // sample or a torn stereo frame. Both clients use independent read cursors.
    std::atomic<bool> done{false};
    auto reader = [&] {
        uint64_t time = 0;
        while (!done.load()) {
            const uint64_t frame = time++ % 100000;
            float output[2];
            buffer.Read(frame + LoopbackBuffer::Delay, output, 1);
            const float expected = static_cast<float>(frame % 1000) / 1000;
            assert((output[0] == 0 && output[1] == 0) ||
                (output[0] == expected && output[1] == -expected));
        }
    };
    std::thread a(reader), b(reader);
    for (uint64_t frame = 0; frame < 100000; ++frame) {
        const float value = static_cast<float>(frame % 1000) / 1000;
        const float input[] = {value, -value};
        buffer.Write(frame, input, 1);
    }
    done.store(true);
    a.join(); b.join();
    std::cout << "PASS: PCM loopback, independent readers, silence, wraparound, reset, finite samples, concurrent overwrite\n";
}
