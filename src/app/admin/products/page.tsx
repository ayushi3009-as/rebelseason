import Link from "next/link";
import { Plus } from "lucide-react";
import { getAllProducts, getProductsCount } from "@/lib/dal/products";
import { Pagination } from "@/components/ui/Pagination";
import Image from "next/image";
import { imageSource } from "@/lib/images";
import { ProductActions } from "./ProductActions";
import { dropStatus, formatDropDateTime } from "@/lib/drop";
import { ClickableRow } from "@/components/ui/ClickableRow";

export const dynamic = "force-dynamic";

export default async function AdminProductsPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | undefined }> }) {
  const resolvedParams = await searchParams;
  const page = Math.max(1, parseInt(resolvedParams.page || "1", 10) || 1);
  const search = (resolvedParams.q || "").trim().slice(0, 100);
  const limit = 10;
  const skip = (page - 1) * limit;

  const [products, total] = await Promise.all([
    getAllProducts({ skip, limit, search }),
    getProductsCount({ search }),
  ]);
  // Passed to the product page so its back/save returns to this same page and search.
  const returnQuery = new URLSearchParams({ ...(search ? { q: search } : {}), ...(page > 1 ? { page: String(page) } : {}) }).toString();
  const totalPages = Math.ceil(total / limit);

  return (
    <div className="p-4 sm:p-6">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Products</h1>
        <Link
          href="/admin/products/new"
          className="bg-black text-white px-4 py-2 rounded-md flex items-center gap-2 hover:bg-gray-800 transition-colors"
        >
          <Plus size={20} />
          Create Product
        </Link>
      </div>

      <form method="get" className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search by product name or category"
          className="flex-1 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-black focus:ring-1 focus:ring-black"
        />
        <div className="flex gap-2">
          <button type="submit" className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white hover:bg-gray-800">
            Search
          </button>
          {search && (
            <Link href="/admin/products" className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
              Clear
            </Link>
          )}
        </div>
      </form>
      {search && (
        <p className="mb-4 text-sm text-gray-500">
          {total} {total === 1 ? "product" : "products"} matching &ldquo;{search}&rdquo;
        </p>
      )}

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-x-auto">
        <table className="w-full min-w-[820px] text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200 text-sm text-gray-600">
              <th className="p-4 font-medium">Image</th>
              <th className="p-4 font-medium">Name</th>
              <th className="p-4 font-medium">Category</th>
              <th className="p-4 font-medium">Price</th>
              <th className="p-4 font-medium">Stock</th>
              <th className="p-4 font-medium">Release</th>
              <th className="p-4 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {products.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-4 text-center text-gray-500">
                  {search ? "No products match your search." : "No products found."}
                </td>
              </tr>
            ) : (
              products.map((product) => (
                <ClickableRow key={product.id} className="border-b border-gray-200 hover:bg-gray-50">
                  <td className="p-4">
                    {product.images?.[0] ? (
                      <Image
                        src={imageSource(product.images[0], 200)}
                        alt={product.name}
                        width={48}
                        height={48}
                        className="w-12 h-12 object-cover rounded-md"
                      />
                    ) : (
                      <div className="w-12 h-12 bg-gray-200 rounded-md flex items-center justify-center text-gray-400 text-xs">
                        No Img
                      </div>
                    )}
                  </td>
                  <td className="p-4 font-medium text-gray-800">
                    <Link href={`/admin/products/${product.id}${returnQuery ? `?from=${encodeURIComponent(returnQuery)}` : ""}`} data-row-link className="hover:underline">
                      {product.name}
                    </Link>
                  </td>
                  <td className="p-4 text-gray-600">
                    {product.category.parent ? `${product.category.parent.name} › ${product.category.name}` : product.category.name}
                    {(product.color || product.shape) && (
                      <div className="text-xs text-gray-400">{[product.color, product.shape].filter(Boolean).join(" · ")}</div>
                    )}
                  </td>
                  <td className="p-4 text-gray-600">
                    ₹{product.price.toLocaleString("en-IN")}
                  </td>
                  <td className="p-4 text-gray-600">
                    {product.hasVariants 
                      ? `${product.variants?.reduce((sum, v) => sum + (v.stock || 0), 0) || 0} (Variants)`
                      : product.stock
                    }
                  </td>
                  <td className="p-4 text-sm">
                    {(() => {
                      const status = dropStatus(product);
                      if (status === "scheduled") {
                        return (
                          <span className="inline-flex flex-col">
                            <span className="inline-flex w-fit items-center rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-600/20">
                              Scheduled
                            </span>
                            <span className="mt-1 text-xs text-gray-500">{formatDropDateTime(product.releaseAt as Date)}</span>
                          </span>
                        );
                      }
                      if (status === "in-drop") {
                        return (
                          <span className="inline-flex w-fit items-center rounded-full bg-pink-50 px-2 py-0.5 text-xs font-medium text-pink-700 ring-1 ring-inset ring-pink-600/20">
                            In Daily Drop
                          </span>
                        );
                      }
                      return <span className="text-xs text-gray-400">Live</span>;
                    })()}
                  </td>
                  <td className="p-4">
                    <ProductActions productId={product.id} returnQuery={returnQuery} />
                  </td>
                </ClickableRow>
              ))
            )}
          </tbody>
        </table>
        {totalPages > 1 && (
          <div className="p-4 border-t border-gray-200">
            <Pagination totalPages={totalPages} currentPage={page} />
          </div>
        )}
      </div>
    </div>
  );
}
