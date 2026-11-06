'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compiledSceneDelegateMetadata:compiled}=require('./ios-scene-lifecycle.cjs');
const name='_TtC7AglitAI18AglitSceneDelegate';
const record=`Contents of (__DATA_CONST,__objc_classlist) section
000000010c2da6c8 0x10cd2e138
    isa        0x10cd4d8e0
    superclass 0x0 _OBJC_CLASS_$_UIResponder
    data       0x10cd2e0da Swift class
        flags          0x184 RO_HAS_CXX_STRUCTORS
        name           0x10896fdb0 ${name}
        baseMethods    0x107f0c0c8
            entsize 12 (relative)
            count   11
        baseProtocols  0x10cc91ec0
            count    1
            list[0]  0x10cc91e08
                name      0x10896fe10 UIWindowSceneDelegate
`;
test('compiled Swift scene survives Release symbol stripping',()=>assert(compiled(record,name)));
test('a raw class-name string is not compiled metadata',()=>assert(!compiled(`Contents of (__TEXT,__cstring) section\n${name}`,name)));
test('a neighboring class cannot supply scene metadata',()=>assert(!compiled(record.replace(name,'OtherSceneDelegate'),name)));
test('a metaclass is not an instantiable scene delegate',()=>assert(!compiled(record.replace('0x184 RO_HAS_CXX_STRUCTORS','0x81 RO_META'),name)));
test('scene metadata requires superclass, methods and scene protocol',()=>{
 for(const value of [record.replace('$_UIResponder','$_NSObject'),record.replace('count   11','count   0'),record.replace('UIWindowSceneDelegate','NSObject')])assert(!compiled(value,name));
});
