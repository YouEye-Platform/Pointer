"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useState } from 'react';
import { api } from '@/lib/api';
import { Icon } from './ui';

const PRICE_LABELS = {input:'Input',output:'Output',cacheRead:'Cache read',cacheWrite:'Cache write'};

export function ProviderModelControls({name,models,onChanged}:{name:string;models:Array<{id:string}>;onChanged:()=>Promise<void>}) {
  const translateInterface = usePointerTranslations();

  const [model,setModel]=useState(''),[label,setLabel]=useState(''),[context,setContext]=useState('');
  const [custom,setCustom]=useState(''),[customName,setCustomName]=useState('');
  const [prices,setPrices]=useState({input:'',output:'',cacheRead:'',cacheWrite:''});
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  async function perform(id:string,task:()=>Promise<unknown>,message:string) {
    setBusy(id);setError('');setNotice('');
    try { await task();await onChanged();setNotice(translateInterface(message)); }
    catch{setError(translateInterface("The change could not finish."));}
    finally{setBusy('');}
  }
  const providerPath=`/api/connections/providers/${encodeURIComponent(name)}`;
  return <details className="panel"><summary><Icon name="box" /><span><strong>{translateInterface("Model names, context and prices")}</strong><small>{translateInterface("Rename a model, set its context window or price, or add one by its ID.")}</small></span><Icon name="chevron" /></summary>
    <div className="panel-body">
    <p className="help">{translateInterface("These settings apply to this provider. Model names shown to apps still come from their Pointer group.")}</p>
    {error&&<div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}{notice&&<div className="notice success" role="status"><Icon name="ok" /><div>{notice}</div></div>}
    <div className="field"><label htmlFor="controls-model">{translateInterface("Choose a model")}</label><select id="controls-model" value={model} onChange={event=>{setModel(event.target.value);setLabel('');setContext('');setPrices({input:'',output:'',cacheRead:'',cacheWrite:''});}}><option value="">{translateInterface("Choose a model")}</option>{models.map(row=><option key={row.id}>{row.id}</option>)}</select><span className="help">{translateInterface("The three settings below change this model.")}</span></div>
    <form className="sub-form" onSubmit={event=>{event.preventDefault();void perform('name',()=>api.put(`${providerPath}/model-display-names`,{modelId:model,displayName:label.trim()}),'Display name saved.');}}>
      <div className="field"><label htmlFor="controls-name">{translateInterface("Display name")}</label><input id="controls-name" value={label} onChange={event=>setLabel(event.target.value)} required maxLength={160}/></div>
      <div className="form-actions"><button disabled={Boolean(busy)||!model}>{translateInterface("Save display name")}</button><button type="button" className="btn-quiet" disabled={Boolean(busy)||!model} onClick={()=>void perform('name',()=>api.put(`${providerPath}/model-display-names`,{modelId:model,displayName:null}),'Provider display name restored.')}>{translateInterface("Use provider name")}</button></div>
    </form>
    {name!=='openai'&&<form className="sub-form" onSubmit={event=>{event.preventDefault();void perform('context',()=>api.put('/api/connections/model-settings',{provider:name,modelId:model,contextWindow:Number(context)}),'Context window saved.');}}>
      <div className="field"><label htmlFor="controls-context">{translateInterface("Model context window (tokens)")}</label><input id="controls-context" type="number" min={1} step={1} required value={context} onChange={event=>setContext(event.target.value)}/>
      <span className="help">{translateInterface("Use the endpoint's supported limit. This does not increase a provider's capacity or an existing conversation's context window.")}</span></div>
      <div className="form-actions"><button disabled={Boolean(busy)||!model}>{translateInterface("Save context window")}</button><button type="button" className="btn-quiet" disabled={Boolean(busy)||!model} onClick={()=>void perform('context',()=>api.put('/api/connections/model-settings',{provider:name,modelId:model,contextWindow:null}),'Discovered context window restored.')}>{translateInterface("Use discovered limit")}</button></div>
    </form>}
    <form className="sub-form" onSubmit={event=>{event.preventDefault();void perform('prices',()=>api.put(`${providerPath}/model-costs`,{modelId:model,cost:Object.fromEntries(Object.entries(prices).map(([key,value])=>[key,Number(value)]))}),'Price estimate saved.');}}>
      <h3>{translateInterface("API price estimate · USD per million tokens")}</h3><p className="help">{translateInterface("Enter all four rates from the provider's price list. Subscription billing is separate.")}</p>
      <div className="form-grid four">{(Object.keys(prices) as Array<keyof typeof prices>).map(field=><div className="field" key={field}><label htmlFor={`price-${field}`}>{translateInterface(PRICE_LABELS[field])}</label><input id={`price-${field}`} type="number" min={0} step="any" required value={prices[field]} onChange={event=>setPrices(current=>({...current,[field]:event.target.value}))}/></div>)}</div>
      <div className="form-actions"><button disabled={Boolean(busy)||!model}>{translateInterface("Save price estimate")}</button><button type="button" className="btn-quiet" disabled={Boolean(busy)||!model} onClick={()=>void perform('prices',()=>api.put(`${providerPath}/model-costs`,{modelId:model,cost:null}),'Price override removed.')}>{translateInterface("Use provider prices")}</button></div>
    </form>
    <form className="sub-form" onSubmit={event=>{event.preventDefault();void perform('custom',()=>api.post('/api/connections/custom-models',{provider:name,modelId:custom.trim(),...(customName.trim()?{displayName:customName.trim()}: {})}),'Model added to provider inventory. Add it to a group to make it available to apps.');}}>
      <h3>{translateInterface("Add an endpoint model")}</h3><p className="help">{translateInterface("Use its exact upstream identifier. Adding a model does not establish availability or provider entitlement.")}</p>
      <div className="form-grid"><div className="field"><label htmlFor="custom-model-id">{translateInterface("Upstream model ID")}</label><input id="custom-model-id" required maxLength={300} value={custom} onChange={event=>setCustom(event.target.value)}/></div><div className="field"><label htmlFor="custom-model-name">{translateInterface("Display name (optional)")}</label><input id="custom-model-name" maxLength={160} value={customName} onChange={event=>setCustomName(event.target.value)}/></div></div>
      <div className="form-actions"><button disabled={Boolean(busy)}>{translateInterface("Add model")}</button></div>
    </form>
    </div>
  </details>;
}
