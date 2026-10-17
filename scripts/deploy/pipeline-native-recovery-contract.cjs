'use strict';
function validate(value,rule){
 if(rule.oneOf||rule.anyOf){let matches=0;for(const r of rule.oneOf||rule.anyOf)try{validate(value,r);matches++;}catch{}if(rule.oneOf?matches!==1:matches===0)throw Error('Closed native recovery union required');return;}
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Invalid native recovery constant');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&type!==rule.type)throw Error('Invalid native recovery type');
 if(type==='object'){if((rule.required??[]).some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown native recovery field');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
 if(type==='array'){if(value.length<(rule.minItems??0)||value.length>(rule.maxItems??Infinity))throw Error('Unbounded native recovery array');for(const item of value)validate(item,rule.items);}
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.maxLength&&value.length>rule.maxLength)||type==='integer'&&rule.minimum!==undefined&&value<rule.minimum)throw Error('Invalid native recovery value');
}
module.exports={validate};
