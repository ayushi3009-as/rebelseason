"use client";

import { useEffect, useState } from "react";
import { Loader2, Upload, Trash2, Plus, ArrowUp, ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadMedia } from "@/lib/media-upload";
import { cldImage, cldVideo, cldVideoPoster, videoFrameSrc } from "@/lib/images";
import { isOurMedia } from "@/lib/media";
import {
  BANNER_SPEC,
  MAX_HERO_BANNERS,
  parseHeroBanners,
  safeBannerLink,
  type BannerSlot,
  type HeroBanner,
} from "@/lib/hero-banners";

function newBannerId() {
  return `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function readImageSize(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(objectUrl);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(objectUrl);
    };
    img.src = objectUrl;
  });
}

export default function StorefrontSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [settings, setSettings] = useState<Record<string, string>>({});

  const [reels, setReels] = useState<string[]>([]);
  const [testimonials, setTestimonials] = useState<string[]>([]);
  const [bannersEnabled, setBannersEnabled] = useState(false);
  const [banners, setBanners] = useState<HeroBanner[]>([]);

  useEffect(() => {
    fetch("/api/admin/settings")
      .then((res) => res.json())
      .then((data) => {
        setSettings(data);
        try {
          if (data.reels_array) setReels(JSON.parse(data.reels_array));
          if (data.testimonials_array) setTestimonials(JSON.parse(data.testimonials_array));
        } catch(e) {}
        setBannersEnabled(data.hero_banners_enabled === "true");
        setBanners(parseHeroBanners(data.hero_banners));
        setLoading(false);
      });
  }, []);

  const addBanner = () => {
    if (banners.length >= MAX_HERO_BANNERS) return;
    setBanners((prev) => [...prev, { id: newBannerId(), desktop: "", mobile: "", link: "", alt: "" }]);
  };

  const updateBanner = (id: string, patch: Partial<HeroBanner>) =>
    setBanners((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));

  const removeBanner = (id: string) => {
    if (!window.confirm("Remove this banner?")) return;
    setBanners((prev) => prev.filter((b) => b.id !== id));
  };

  const moveBanner = (index: number, direction: -1 | 1) =>
    setBanners((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const handleBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>, id: string, slot: BannerSlot) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      alert("Banners must be images (JPG, PNG or WebP).");
      input.value = "";
      return;
    }

    const spec = BANNER_SPEC[slot];
    const size = await readImageSize(file);
    if (size) {
      const targetRatio = spec.width / spec.height;
      const ratioOff = Math.abs(size.width / size.height - targetRatio) / targetRatio > 0.2;
      const tooSmall = size.width < spec.minWidth;
      if (ratioOff || tooSmall) {
        const proceed = window.confirm(
          `This image is ${size.width} × ${size.height} px. The ${spec.label.toLowerCase()} banner works best at ${spec.width} × ${spec.height} px.\n\n` +
            `${ratioOff ? "Its shape differs, so parts of it will be cropped. " : ""}${tooSmall ? "It is small, so it may look blurry. " : ""}\n\nUpload anyway?`
        );
        if (!proceed) {
          input.value = "";
          return;
        }
      }
    }

    setUploading(`${id}:${slot}`);
    try {
      const secureUrl = await uploadMedia(file, "rebel-season/storefront");
      updateBanner(id, { [slot]: secureUrl });
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? `Upload failed: ${err.message}` : "Upload failed. Make sure the file is not corrupted.");
    } finally {
      input.value = "";
      setUploading(null);
    }
  };

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>, type: 'reels' | 'testimonials') => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(type);

    try {
      const secureUrl = await uploadMedia(file, "rebel-season/storefront");

      if (type === 'reels') {
        setReels(prev => [...prev, secureUrl]);
      } else {
        setTestimonials(prev => [...prev, secureUrl]);
      }
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? `Upload failed: ${err.message}` : "Upload failed. Make sure the file is not corrupted.");
    } finally {
      e.target.value = "";
      setUploading(null);
    }
  };

  const removeMedia = (index: number, type: 'reels' | 'testimonials') => {
    if (type === 'reels') {
      setReels(prev => prev.filter((_, i) => i !== index));
    } else {
      setTestimonials(prev => prev.filter((_, i) => i !== index));
    }
  };

  const handleSave = async () => {
    // Banners must be complete before they can go live: both sizes, and a valid link if one is given.
    for (let i = 0; i < banners.length; i++) {
      const b = banners[i];
      if (!b.desktop || !b.mobile) {
        alert(`Banner ${i + 1} needs both a desktop image and a mobile image (or remove the banner).`);
        return;
      }
      if (b.link.trim() && !safeBannerLink(b.link)) {
        alert(`Banner ${i + 1}: the link must start with / (for example /products) or https://`);
        return;
      }
    }
    if (bannersEnabled && banners.length === 0) {
      alert("Add at least one banner before turning banners on, or switch banners off to keep the current hero section.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...settings,
        reels_array: JSON.stringify(reels),
        testimonials_array: JSON.stringify(testimonials),
        hero_banners: JSON.stringify(
          banners.map((b) => ({ id: b.id, desktop: b.desktop, mobile: b.mobile, link: safeBannerLink(b.link), alt: b.alt.trim() }))
        ),
        hero_banners_enabled: bannersEnabled ? "true" : "false",
      };
      
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) alert("Settings saved!");
      else alert("Failed to save.");
    } catch (err) {
      alert("An error occurred");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-500" /></div>;

  const renderMediaGrid = (items: string[], type: 'reels' | 'testimonials') => (
    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
      {items.map((url, i) => (
        <div key={i} className="relative border border-gray-200 rounded-md bg-gray-50 aspect-[9/16] overflow-hidden group">
          {url.match(/\.(mp4|webm|ogg)$/i) ? (
            <video src={videoFrameSrc(cldVideo(url))} poster={cldVideoPoster(url) || undefined} className="w-full h-full object-cover" preload={isOurMedia(url) ? "metadata" : "none"} controls muted playsInline />
          ) : (
            <img src={cldImage(url, 200)} loading="lazy" className="w-full h-full object-cover" alt="Media" />
          )}
          <button 
            onClick={() => removeMedia(i, type)}
            aria-label="Remove"
            className="absolute top-2 right-2 bg-white/90 p-1.5 rounded-full text-red-600 shadow-sm transition-opacity lg:opacity-0 lg:group-hover:opacity-100"
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      
      <label className="cursor-pointer border-2 border-dashed border-gray-300 rounded-md bg-gray-50 aspect-[9/16] flex flex-col items-center justify-center hover:bg-gray-100 transition-colors">
        {uploading === type ? <Loader2 size={24} className="animate-spin text-gray-400" /> : <Plus size={24} className="text-gray-400" />}
        <span className="text-sm font-medium text-gray-500 mt-2">Add {type === 'reels' ? 'Reel' : 'Image'}</span>
        <input type="file" className="hidden" accept="image/*,video/*" onChange={(e) => handleMediaUpload(e, type)} disabled={uploading !== null} />
      </label>
    </div>
  );

  return (
    <div className="p-6 max-w-6xl">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Storefront Media Settings</h1>
        <Button onClick={handleSave} disabled={saving} className="bg-black text-white px-6">
          {saving ? "Saving..." : "Save Changes"}
        </Button>
      </div>

      <div className="space-y-8">
        <div className="bg-white p-6 rounded-lg border shadow-sm">
          <h2 className="text-xl font-semibold mb-1">Home Page Banners</h2>
          <p className="text-sm text-gray-500 mb-4 border-b pb-4">
            Show your own banners at the top of the home page instead of the default hero section.
            Upload a separate image for desktop and for mobile. Remember to press <strong>Save Changes</strong>.
          </p>

          <label className="flex items-start gap-3 cursor-pointer mb-6 select-none">
            <input
              type="checkbox"
              role="switch"
              checked={bannersEnabled}
              onChange={(e) => setBannersEnabled(e.target.checked)}
              className="mt-1 h-5 w-5 accent-black"
            />
            <span>
              <span className="block font-medium text-gray-800">Show banners on the home page</span>
              <span className="block text-sm text-gray-500">
                {bannersEnabled
                  ? banners.length > 0
                    ? "ON: the banners below replace the default hero section."
                    : "ON, but there are no banners yet. Add one below, otherwise the default hero section stays."
                  : "OFF: the default hero section (“Browse our latest products”) is shown. Your banners are kept for later."}
              </span>
            </span>
          </label>

          <div className="space-y-6">
            {banners.map((banner, index) => (
              <div key={banner.id} className="border border-gray-200 rounded-lg p-4 bg-gray-50/50">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-medium text-gray-800">Banner {index + 1}</h3>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => moveBanner(index, -1)} disabled={index === 0} aria-label="Move banner up" className="p-2 rounded hover:bg-gray-200 disabled:opacity-30 disabled:hover:bg-transparent">
                      <ArrowUp size={16} />
                    </button>
                    <button type="button" onClick={() => moveBanner(index, 1)} disabled={index === banners.length - 1} aria-label="Move banner down" className="p-2 rounded hover:bg-gray-200 disabled:opacity-30 disabled:hover:bg-transparent">
                      <ArrowDown size={16} />
                    </button>
                    <button type="button" onClick={() => removeBanner(banner.id)} aria-label="Remove banner" className="p-2 rounded text-red-600 hover:bg-red-50">
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
                  {(["desktop", "mobile"] as const).map((slot) => {
                    const spec = BANNER_SPEC[slot];
                    const url = banner[slot];
                    const busy = uploading === `${banner.id}:${slot}`;
                    return (
                      <div key={slot}>
                        <p className="text-sm font-medium text-gray-700">{spec.label} image</p>
                        <p className="text-xs text-gray-500 mb-2">
                          Best size {spec.width} × {spec.height} px · JPG, PNG or WebP · max 10 MB
                        </p>
                        <label
                          className="relative flex cursor-pointer items-center justify-center overflow-hidden rounded-md border-2 border-dashed border-gray-300 bg-white hover:bg-gray-100 transition-colors"
                          style={{ aspectRatio: `${spec.width} / ${spec.height}` }}
                        >
                          {url ? (
                            <img src={cldImage(url, 600)} alt={`${spec.label} banner preview`} className="absolute inset-0 h-full w-full object-cover" />
                          ) : null}
                          <span className={`relative z-10 flex flex-col items-center gap-1 text-sm font-medium ${url ? "rounded bg-white/90 px-3 py-1.5 text-gray-700 shadow-sm" : "text-gray-500"}`}>
                            {busy ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
                            {busy ? "Uploading…" : url ? "Replace" : `Upload ${spec.label.toLowerCase()} image`}
                          </span>
                          <input
                            type="file"
                            className="hidden"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => handleBannerUpload(e, banner.id, slot)}
                            disabled={uploading !== null}
                          />
                        </label>
                      </div>
                    );
                  })}
                </div>

                <div className="grid gap-4 mt-4 md:grid-cols-2">
                  <label className="block">
                    <span className="text-sm font-medium text-gray-700">Link when clicked (optional)</span>
                    <input
                      type="text"
                      value={banner.link}
                      onChange={(e) => updateBanner(banner.id, { link: e.target.value })}
                      placeholder="/products or https://…"
                      maxLength={500}
                      className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block">
                    <span className="text-sm font-medium text-gray-700">Description for screen readers (optional)</span>
                    <input
                      type="text"
                      value={banner.alt}
                      onChange={(e) => updateBanner(banner.id, { alt: e.target.value })}
                      placeholder="e.g. Winter sale, up to 40% off"
                      maxLength={200}
                      className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={addBanner}
            disabled={banners.length >= MAX_HERO_BANNERS}
            className="mt-6 inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
          >
            <Plus size={16} /> Add banner
          </button>
          <p className="mt-2 text-xs text-gray-500">
            Up to {MAX_HERO_BANNERS} banners. With more than one, they slide automatically every few seconds, in the order shown here.
          </p>
        </div>

        <div className="bg-white p-6 rounded-lg border shadow-sm">
          <h2 className="text-xl font-semibold mb-4 border-b pb-2">Reels Section Media</h2>
          {renderMediaGrid(reels, 'reels')}
        </div>

        <div className="bg-white p-6 rounded-lg border shadow-sm">
          <h2 className="text-xl font-semibold mb-4 border-b pb-2">Testimonials Section Media</h2>
          {renderMediaGrid(testimonials, 'testimonials')}
        </div>
      </div>
    </div>
  );
}
