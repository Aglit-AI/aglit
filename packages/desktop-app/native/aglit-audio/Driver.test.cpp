#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CoreFoundation.h>
#include <cassert>
#include <cstring>
#include <dlfcn.h>
#include <iostream>

int main(int argc, char** argv) {
    assert(argc == 2);
    void* library = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    if (!library) { std::cerr << dlerror() << '\n'; return 1; }
    using Factory = void* (*)(CFAllocatorRef, CFUUIDRef);
    auto factory = reinterpret_cast<Factory>(dlsym(library, "AglitAudioEntryPoint"));
    assert(factory && factory(nullptr, nullptr) == nullptr);
    auto driver = static_cast<AudioServerPlugInDriverRef>(factory(nullptr, kAudioServerPlugInTypeUUID));
    assert(driver && *driver);
    auto read = [&](AudioObjectID object, AudioObjectPropertySelector selector,
        AudioObjectPropertyScope scope, void* result, UInt32 capacity) {
        AudioObjectPropertyAddress address{selector, scope, kAudioObjectPropertyElementMain};
        UInt32 size = 0;
        const OSStatus status = (*driver)->GetPropertyData(driver, object, 0, &address,
            0, nullptr, capacity, &size, result);
        assert(status == noErr && size == capacity);
    };
    AudioObjectID device = 0;
    read(kAudioObjectPlugInObject, kAudioPlugInPropertyDeviceList,
        kAudioObjectPropertyScopeGlobal, &device, sizeof(device));
    assert(device != kAudioObjectUnknown);
    CFStringRef uid = nullptr;
    read(device, kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal, &uid, sizeof(uid));
    assert(uid && CFEqual(uid, CFSTR("ai.aglit.audio.microphone")));
    CFRelease(uid);
    for (auto scope : {kAudioObjectPropertyScopeInput, kAudioObjectPropertyScopeOutput}) {
        AudioObjectID stream = 0;
        read(device, kAudioDevicePropertyStreams, scope, &stream, sizeof(stream));
        assert(stream != kAudioObjectUnknown);
        AudioStreamBasicDescription format{};
        read(stream, kAudioStreamPropertyPhysicalFormat, kAudioObjectPropertyScopeGlobal,
            &format, sizeof(format));
        assert(format.mSampleRate == 48000 && format.mChannelsPerFrame == 2 &&
            format.mBitsPerChannel == 32 && format.mBytesPerFrame == 8 &&
            (format.mFormatFlags & kAudioFormatFlagIsFloat));
    }
    std::cout << "PASS: compiled plugin loads, factory rejects invalid type, stable microphone UID, stereo Float32 input/output at 48kHz\n";
    // Keep the module loaded until process exit: its static driver owns callbacks.
}
