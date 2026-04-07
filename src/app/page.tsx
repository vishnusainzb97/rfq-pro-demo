"use client";

import React, { useState, useCallback, useEffect } from "react";
import { useDropzone } from "react-dropzone";
import { motion, AnimatePresence } from "framer-motion";
import Groq from "groq-sdk";
import * as XLSX from "xlsx";
import { 
  Settings, Download, CheckCircle, AlertCircle, 
  UploadCloud, FileText, FileImage, FileCode2,
  Trash2, Play, Sparkles, Loader2, Workflow
} from "lucide-react";

// Dynamically load PDF.js in the browser only to avoid SSR issues
let pdfjsLib: any = null;

const SYSTEM_PROMPT = "You are an expert AI data extraction assistant for a Life Sciences company. Given a document, image, or email containing a Request for Quote (RFQ) for chemical compositions, extract the chemical items listed and return ONLY a valid JSON array of objects. Do not wrap the JSON in Markdown formatting. Output exactly the raw JSON array. Each object in the array should conform to this structure: {\"Chemical Name\": \"Name of the chemical\", \"Qty\": \"Numerical quantity without text e.g. 5.31\", \"Units\": \"Units e.g. Kg or Ltr\", \"Unit Cost (INR)\": \"Price per unit as clean numeric value\", \"Source\": \"Name of the vendor or company\", \"Country\": \"Country of the vendor\", \"Lead Time\": \"Expected delivery time\"}. If a field is not present, use null for numerical fields or empty string for text fields.";

function cleanLLMResponse(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith("```json")) cleaned = cleaned.slice(7);
  else if (cleaned.startsWith("```")) cleaned = cleaned.slice(3);
  if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3);
  return cleaned.trim();
}

type UploadedFile = {
  id: string;
  file: File;
  preview?: string;
  type: "image" | "pdf" | "text";
  status: "pending" | "processing" | "success" | "error";
};

export default function Home() {
  const [apiKey, setApiKey] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [extractedData, setExtractedData] = useState<any[]>([]);
  const [globalStatus, setGlobalStatus] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => {
    // Initialize PDF.js client-side
    import("pdfjs-dist").then((pdfjs) => {
      pdfjsLib = pdfjs;
      pdfjsLib.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
    }).catch(console.error);
  }, []);

  const onDrop = useCallback((acceptedFiles: File[]) => {
    const newFiles = acceptedFiles.map((file) => {
      let type: "image" | "pdf" | "text" = "text";
      if (file.type.includes("image")) type = "image";
      else if (file.type.includes("pdf")) type = "pdf";

      return {
        id: Math.random().toString(36).substring(7),
        file,
        preview: type === "image" ? URL.createObjectURL(file) : undefined,
        type,
        status: "pending" as const,
      };
    });
    setFiles((prev) => [...prev, ...newFiles]);
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      "image/jpeg": [],
      "image/png": [],
      "application/pdf": [],
      "text/plain": [],
    },
  });

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve((reader.result as string).split(',')[1]);
      reader.onerror = error => reject(error);
    });
  };

  const extractTextFromPDF = async (file: File): Promise<string> => {
    if (!pdfjsLib) throw new Error("PDF Library not loaded");
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    let fullText = "";
    for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        const pageText = textContent.items.map((item: any) => item.str).join(" ");
        fullText += pageText + "\n";
    }
    return fullText;
  };

  const extractTextFromFile = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsText(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = error => reject(error);
    });
  };

  const processFiles = async () => {
    if (!apiKey) {
      alert("Please enter your Groq API Key.");
      return;
    }
    if (files.length === 0) {
      alert("Please upload at least one file to process.");
      return;
    }

    setIsProcessing(true);
    setGlobalStatus("Initializing AI Pipeline...");
    setExtractedData([]);

    try {
      const client = new Groq({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
      const allExtractedItems: any[] = [];

      for (let i = 0; i < files.length; i++) {
        const fileObj = files[i];
        
        // Mark current file as processing
        setFiles(prev => prev.map(f => f.id === fileObj.id ? { ...f, status: "processing" } : f));
        
        try {
          let response;
          
          if (fileObj.type === "image") {
            setGlobalStatus(`Analyzing Image: ${fileObj.file.name}...`);
            const base64Image = await fileToBase64(fileObj.file);
            response = await client.chat.completions.create({
              model: "llama-3.2-90b-vision-preview",
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                {
                  role: "user",
                  content: [
                    { type: "text", text: "Please extract the chemical quote data from this image." },
                    { type: "image_url", image_url: { url: `data:${fileObj.file.type};base64,${base64Image}` } }
                  ]
                }
              ],
              temperature: 0,
              max_tokens: 1024,
            });
          } else {
            setGlobalStatus(`Parsing Text/PDF: ${fileObj.file.name}...`);
            // Handle PDF or Plain text
            let textContent = "";
            if (fileObj.type === "pdf") {
               textContent = await extractTextFromPDF(fileObj.file);
            } else {
               textContent = await extractTextFromFile(fileObj.file);
            }

            response = await client.chat.completions.create({
              model: "llama-3.3-70b-versatile",
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: "Extract data from this text:\n\n" + textContent },
              ],
              temperature: 0,
              max_tokens: 1024,
            });
          }

          const rawText = response.choices[0].message.content || "[]";
          const cleaned = cleanLLMResponse(rawText);

          const parsed = JSON.parse(cleaned);
          const items = Array.isArray(parsed) ? parsed : [parsed];
          allExtractedItems.push(...items);
          
          setFiles(prev => prev.map(f => f.id === fileObj.id ? { ...f, status: "success" } : f));
        } catch (e: any) {
          console.error(`Error processing ${fileObj.file.name}:`, e);
          setFiles(prev => prev.map(f => f.id === fileObj.id ? { ...f, status: "error" } : f));
        }
      }

      // Compute enhanced data
      const finalData = allExtractedItems.map((item) => {
        const qty = parseFloat(item?.Qty) || 0;
        const unitCost = parseFloat(item?.["Unit Cost (INR)"]) || 0;
        return {
          ...item,
          "Total Cost (INR)": Math.round(qty * unitCost * 100) / 100,
        };
      });

      setExtractedData(finalData);
      setGlobalStatus(`Extraction complete! Total items: ${finalData.length}`);

    } catch (err: any) {
      console.error(err);
      setGlobalStatus("Pipeline Error: " + err.message);
    } finally {
      setIsProcessing(false);
    }
  };

  const downloadExcel = () => {
    if (extractedData.length === 0) return;
    const worksheet = XLSX.utils.json_to_sheet(extractedData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "AI Extracted Data");
    XLSX.writeFile(workbook, "RFQ_Automation_Data.xlsx");
  };

  return (
    <div className="min-h-screen bg-[#050505] text-white flex flex-col md:flex-row relative">
      <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-blue-500/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] bg-purple-500/10 rounded-full blur-[120px] pointer-events-none" />

      {/* Sidebar */}
      <div className="w-full md:w-80 glass-card border-r border-white/5 p-6 flex flex-col gap-8 z-10">
        <div className="flex items-center gap-3 border-b border-white/5 pb-6">
          <div className="p-2 bg-blue-500/20 rounded-lg backdrop-blur-md">
            <Workflow className="text-blue-400" size={24} />
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">Nexus AI</h2>
        </div>

        <div className="flex flex-col gap-3">
          <label className="text-sm font-medium text-gray-300 flex items-center gap-2">
            <Settings size={16} /> Inference Config
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            className="w-full bg-black/40 border border-white/10 rounded-xl p-3 text-sm text-white focus:outline-none focus:border-blue-500/50 transition-colors placeholder:text-gray-600 shadow-inner"
            placeholder="groq_api_key..."
          />
          <p className="text-xs text-gray-500 font-light">Key processed securely in-browser via Groq SDK.</p>
        </div>

        <div className="mt-auto border-t border-white/5 pt-6">
           <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">Model Stack</h3>
           <div className="flex flex-col gap-2 text-sm text-gray-400">
             <div className="flex items-center justify-between"><span className="flex items-center gap-2"><Sparkles size={14} className="text-amber-400"/> Vision</span> <span className="text-xs font-mono">Llama-3.2-90B</span></div>
             <div className="flex items-center justify-between"><span className="flex items-center gap-2"><FileText size={14} className="text-blue-400"/> Documents</span> <span className="text-xs font-mono">Llama-3.3-70B</span></div>
           </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 p-6 lg:p-12 h-screen overflow-y-auto z-10 nice-scroll">
        <div className="max-w-5xl mx-auto space-y-8">
          
          {/* Header */}
          <div>
            <h1 className="text-4xl lg:text-5xl font-bold tracking-tight mb-3">
              Automated <span className="text-gradient">RFQ Parsing</span>
            </h1>
            <p className="text-gray-400 text-lg font-light max-w-2xl">
              Upload unstructured PDFs, Images, or text emails. Our multimodal pipeline extracts structured chemical datasets instantly.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
             
             {/* Left Column: Dropzone */}
             <div className="space-y-4">
                <div 
                  {...getRootProps()} 
                  className={`glass-card rounded-2xl p-8 border-2 border-dashed transition-all duration-300 cursor-pointer flex flex-col items-center justify-center min-h-[250px]
                  ${isDragActive ? 'border-blue-500/50 bg-blue-500/5' : 'border-white/10 hover:border-white/20 hover:bg-white/[0.02]'}`}
                >
                  <input {...getInputProps()} />
                  <div className="p-4 bg-white/5 rounded-full mb-4">
                    <UploadCloud size={32} className="text-blue-400" />
                  </div>
                  <h3 className="text-lg font-medium text-white mb-2">Drag & drop files</h3>
                  <p className="text-sm text-gray-500 text-center px-4">
                    Supports <span className="text-gray-300">.PDF</span>, <span className="text-gray-300">.PNG</span>, <span className="text-gray-300">.JPG</span>, and <span className="text-gray-300">.TXT</span>
                  </p>
                </div>

                <AnimatePresence>
                  {files.length > 0 && (
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
                      {files.map(f => (
                        <div key={f.id} className="glass-card rounded-xl p-3 flex items-center justify-between group">
                          <div className="flex items-center gap-3 overflow-hidden">
                            <div className="p-2 bg-white/5 rounded-lg shrink-0">
                               {f.type === 'pdf' ? <FileText size={18} className="text-red-400"/> : 
                                f.type === 'image' ? <FileImage size={18} className="text-emerald-400"/> : 
                                <FileCode2 size={18} className="text-gray-400"/>}
                            </div>
                            <div className="truncate">
                              <p className="text-sm font-medium truncate">{f.file.name}</p>
                              <p className="text-xs text-gray-500 uppercase tracking-wider">{f.type} • {(f.file.size / 1024).toFixed(1)} KB</p>
                            </div>
                          </div>
                          
                          <div className="flex items-center gap-3 pr-2">
                             {f.status === 'processing' && <Loader2 size={16} className="text-blue-400 animate-spin" />}
                             {f.status === 'success' && <CheckCircle size={16} className="text-emerald-400" />}
                             {f.status === 'error' && <AlertCircle size={16} className="text-red-400" />}
                             <button onClick={() => removeFile(f.id)} className="text-gray-500 hover:text-red-400 transition-colors opacity-0 group-hover:opacity-100 disabled:opacity-0">
                               <Trash2 size={16} />
                             </button>
                          </div>
                        </div>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>

                <button 
                  onClick={processFiles}
                  disabled={isProcessing || files.length === 0}
                  className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-500 text-white shadow-[0_0_20px_rgba(37,99,235,0.3)] py-4 rounded-xl font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none"
                >
                  {isProcessing ? (
                    <><Loader2 size={18} className="animate-spin" /> Processing Multimodal Pipeline...</>
                  ) : (
                    <><Play size={18} fill="currentColor" /> Initiate AI Extraction</>
                  )}
                </button>
                {globalStatus && <p className="text-sm text-center text-blue-400/80 animate-pulse">{globalStatus}</p>}
             </div>

             {/* Right Column: Results Table */}
             <div className="glass-card rounded-2xl border border-white/10 flex flex-col overflow-hidden shadow-2xl h-full min-h-[500px]">
                <div className="p-5 border-b border-white/5 flex items-center justify-between bg-white/[0.01]">
                   <h2 className="font-semibold flex items-center gap-2">
                     <CheckCircle size={18} className="text-emerald-400" />
                     Structured Output
                   </h2>
                   <button 
                    onClick={downloadExcel}
                    disabled={extractedData.length === 0}
                    className="text-xs font-medium bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 py-1.5 px-3 rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                   >
                     <Download size={14} /> Export .XLSX
                   </button>
                </div>
                
                <div className="p-4 flex-1 overflow-x-auto nice-scroll">
                  {extractedData.length > 0 ? (
                    <table className="w-full text-sm text-left whitespace-nowrap">
                      <thead>
                        <tr className="text-gray-500 border-b border-white/5 uppercase tracking-wider text-[10px]">
                          <th className="pb-3 px-2">Chemical Name</th>
                          <th className="pb-3 px-2">Qty</th>
                          <th className="pb-3 px-2">Units</th>
                          <th className="pb-3 px-2">Total (INR)</th>
                          <th className="pb-3 px-2 text-right">Lead Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {extractedData.map((row, idx) => (
                          <motion.tr 
                            initial={{ opacity: 0, x: -10 }} 
                            animate={{ opacity: 1, x: 0 }} 
                            transition={{ delay: idx * 0.05 }}
                            key={idx} 
                            className="hover:bg-white/[0.02]"
                          >
                            <td className="py-3 px-2 font-medium text-blue-100">{row['Chemical Name'] || '-'}</td>
                            <td className="py-3 px-2 text-gray-300">{row['Qty'] || '-'}</td>
                            <td className="py-3 px-2 text-gray-400">{row['Units'] || '-'}</td>
                            <td className="py-3 px-2 text-emerald-300 font-mono">{row['Total Cost (INR)'] || '-'}</td>
                            <td className="py-3 px-2 text-gray-500 text-right text-xs">{row['Lead Time'] || '-'}</td>
                          </motion.tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="h-full flex flex-col items-center justify-center text-center opacity-50 p-8 pt-20">
                      <Sparkles size={40} className="mb-4 text-gray-400" />
                      <p className="text-gray-400">Data array empty. Upload files and run the extraction to view the populated database.</p>
                    </div>
                  )}
                </div>
             </div>

          </div>
        </div>
      </div>
    </div>
  );
}
