'use strict';
// Closed private artifact contract. The qualified parent socket supplies its
// own nativeBuild authority separately; it is never accepted from this file.
const schema=require('./pipeline-customer-download-receipt.schema.json');
function validate(value,rule=schema){
 if(rule.$ref)return validate(value,schema.$defs[rule.$ref.split('/').pop()]);
 if(rule.oneOf){let count=0;for(const choice of rule.oneOf)try{validate(value,choice);count++;}catch{}if(count!==1)throw Error('Invalid native download union');return value;}
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Invalid native download constant');
 const type=Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&type!==rule.type)throw Error('Invalid native download type');
 if(type==='integer'&&(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum))throw Error('Invalid native download number');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.minLength&&value.length<rule.minLength||rule.maxLength&&value.length>rule.maxLength))throw Error('Invalid native download string');
 if(type==='array'){if(rule.minItems!==undefined&&value.length<rule.minItems||rule.maxItems!==undefined&&value.length>rule.maxItems)throw Error('Unbounded native download array');for(const item of value)validate(item,rule.items);}
 if(type==='object'){if(!value||rule.required?.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown or missing native download field');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
 return value;
}
module.exports={parseNativeDownloadReceipt:value=>validate(value)};
