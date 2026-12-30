import { useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useCategories, type Category } from '@/hooks/useCategories';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { Pencil, Trash2, Plus, Lock, ChevronRight, ChevronDown, PackagePlus, X, Loader2 } from 'lucide-react';
import { SubcategoryProductPicker } from './SubcategoryProductPicker';

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

export function CategoriesManagement() {
  const { categories, primaries, getDescendantsOf, reload } = useCategories();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState('');
  const [displayOrder, setDisplayOrder] = useState('0');
  const [parentId, setParentId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [pickerSub, setPickerSub] = useState<{ name: string; primaryName?: string; ancestorSubNames?: string[] } | null>(null);
  const [expandedSub, setExpandedSub] = useState<Category | null>(null);
  const [expandedProducts, setExpandedProducts] = useState<
    { id: string; name: string; image_url: string | null; price: number | null }[]
  >([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const toggleExpand = async (sub: Category) => {
    if (expandedSub?.id === sub.id) {
      setExpandedSub(null);
      setExpandedProducts([]);
      return;
    }
    setExpandedSub(sub);
    setLoadingProducts(true);

    // Produtos ligados a este grupo (N:N) + o campo legado
    const { data: links } = await supabase
      .from('product_categories')
      .select('product_id')
      .eq('category_id', sub.id)
      .limit(20000);
    const linkedIds = Array.from(new Set((links || []).map((l: any) => l.product_id)));

    let query = supabase.from('products').select('id, name, image_url, price').is('deleted_at', null).order('name');
    query = linkedIds.length
      ? query.or(`subcategory.eq."${sub.name.replace(/"/g, '')}",id.in.(${linkedIds.join(',')})`)
      : query.eq('subcategory', sub.name);

    const { data } = await query;
    setExpandedProducts(data || []);
    setLoadingProducts(false);
  };

  const removeProductFromSub = async (productId: string) => {
    if (!expandedSub) return;
    setRemovingId(productId);
    await supabase
      .from('product_categories')
      .delete()
      .eq('product_id', productId)
      .eq('category_id', expandedSub.id);
    const { error } = await supabase
      .from('products')
      .update({ subcategory: null })
      .eq('id', productId)
      .eq('subcategory', expandedSub.name);
    setRemovingId(null);
    if (error) {
      toast({ title: 'Erro ao remover produto', description: error.message, variant: 'destructive' });
      return;
    }
    setExpandedProducts((prev) => prev.filter((p) => p.id !== productId));
    toast({ title: 'Produto removido da categoria' });
  };

  const openNew = (presetParentId?: string) => {
    setEditing(null);
    setName('');
    setDescription('');
    setIcon('');
    setDisplayOrder('0');
    setParentId(presetParentId || '');
    setOpen(true);
  };

  const openEdit = (cat: Category) => {
    setEditing(cat);
    setName(cat.name);
    setDescription(cat.description || '');
    setIcon(cat.icon || '');
    setDisplayOrder(String(cat.display_order));
    setParentId(cat.parent_id || '');
    setOpen(true);
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast({ title: 'Nome obrigatório', variant: 'destructive' });
      return;
    }
    if (!parentId && !editing?.is_primary) {
      toast({
        title: 'Categoria pai obrigatória',
        description: 'Toda subcategoria precisa ficar dentro de outra categoria.',
        variant: 'destructive',
      });
      return;
    }
    if (
      editing &&
      parentId &&
      getDescendantsOf(editing.id).some((d) => d.id === parentId)
    ) {
      toast({
        title: 'Escolha inválida',
        description: 'Uma categoria não pode ficar dentro de uma das suas próprias subcategorias.',
        variant: 'destructive',
      });
      return;
    }

    setSaving(true);
    try {
      // Para subcategorias, prefixa o slug com o da primária pai pra evitar
      // conflitos de unique entre subs de primárias diferentes (ex: "Lanterna"
      // em "Acessórios" e em "Iluminação").
      const parent = parentId ? categories.find((c) => c.id === parentId) : null;
      const baseSlug = slugify(name);
      const finalSlug =
        editing?.is_primary || !parent ? baseSlug : `${parent.slug}-${baseSlug}`;

      const payload: any = {
        slug: finalSlug,
        description: description.trim() || null,
        icon: icon.trim() || null,
        display_order: parseInt(displayOrder) || 0,
        parent_id: parentId || null,
      };

      // Don't send name on primary edit (DB blocks it anyway)
      if (!editing?.is_primary) {
        payload.name = name.trim();
      }

      if (editing) {
        const { error } = await supabase
          .from('categories')
          .update(payload)
          .eq('id', editing.id);
        if (error) throw error;
        toast({ title: 'Categoria atualizada!' });
      } else {
        const { error } = await supabase
          .from('categories')
          .insert([{ ...payload, name: name.trim() }]);
        if (error) throw error;
        toast({ title: 'Subcategoria criada!' });
      }

      setOpen(false);
      reload();
    } catch (error: any) {
      const isDuplicate =
        error?.code === '23505' ||
        /duplicate key|already exists|categories_name_key|categories_slug_key/i.test(
          error?.message || ''
        );
      toast({
        title: isDuplicate ? 'Nome já existe' : 'Erro ao salvar',
        description: isDuplicate
          ? `Já existe uma categoria chamada "${name.trim()}". Escolha outro nome.`
          : error.message,
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (cat: Category) => {
    if (cat.is_primary) {
      toast({
        title: 'Categoria primária protegida',
        description: 'Categorias primárias não podem ser excluídas.',
        variant: 'destructive',
      });
      return;
    }

    const children = getDescendantsOf(cat.id);
    if (children.length > 0) {
      toast({
        title: 'Não é possível excluir',
        description: `"${cat.name}" tem ${children.length} subcategoria(s) dentro dela. Exclua-as antes.`,
        variant: 'destructive',
      });
      return;
    }

    const { count } = await supabase
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('subcategory', cat.name);

    if (count && count > 0) {
      toast({
        title: 'Não é possível excluir',
        description: `Existem ${count} produto(s) usando esta subcategoria. Reclassifique-os antes.`,
        variant: 'destructive',
      });
      return;
    }

    if (!confirm(`Excluir a subcategoria "${cat.name}"?`)) return;

    const { error } = await supabase.from('categories').delete().eq('id', cat.id);
    if (error) {
      toast({ title: 'Erro ao excluir', description: error.message, variant: 'destructive' });
    } else {
      toast({ title: 'Subcategoria excluída!' });
      reload();
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle>Gerenciar Categorias</CardTitle>
          <p className="text-sm text-muted-foreground mt-1">
            Categorias primárias são fixas. Você pode criar subcategorias dentro de cada uma.
          </p>
        </div>
        <Button onClick={() => openNew()}>
          <Plus className="w-4 h-4 mr-2" />
          Nova Subcategoria
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        {primaries.length === 0 ? (
          <p className="text-center text-muted-foreground py-8">
            Nenhuma categoria primária encontrada.
          </p>
        ) : (
          primaries.map((primary) => {
            const subs = getDescendantsOf(primary.id);
            return (
              <div key={primary.id} className="border rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-muted-foreground" />
                    <h3 className="font-semibold text-lg">{primary.name}</h3>
                    <Badge variant="secondary" className="text-xs">
                      Primária
                    </Badge>
                    <Badge variant="outline" className="text-xs">
                      {subs.length} subcategoria{subs.length !== 1 ? 's' : ''}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openEdit(primary)}
                      title="Editar ícone, descrição ou ordem"
                    >
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openNew(primary.id)}
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" />
                      Adicionar sub
                    </Button>
                  </div>
                </div>

                {subs.length > 0 && (
                  <div className="pl-6 space-y-2">
                    {subs.map((sub) => (
                      <div
                        key={sub.id}
                        style={{ marginLeft: (sub.depth - 1) * 20 }}
                        className="space-y-0"
                      >
                      <div className="flex items-center justify-between py-2 px-3 rounded-md bg-muted/40">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleExpand(sub)}
                            className="p-0.5 rounded hover:bg-muted"
                            title="Ver produtos desta categoria"
                          >
                            {expandedSub?.id === sub.id ? (
                              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" />
                            )}
                          </button>
                          <span className="font-medium">{sub.name}</span>
                          {sub.depth > 1 && (
                            <Badge variant="outline" className="text-[10px]">
                              nível {sub.depth}
                            </Badge>
                          )}
                          {sub.description && (
                            <span className="text-xs text-muted-foreground">
                              — {sub.description}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setPickerSub({
                                name: sub.name,
                                primaryName: primary.name,
                                ancestorSubNames: (() => {
                                  const names: string[] = [];
                                  let cur = categories.find((c) => c.id === sub.parent_id);
                                  while (cur && cur.id !== primary.id) {
                                    names.push(cur.name);
                                    cur = categories.find((c) => c.id === cur!.parent_id);
                                  }
                                  return names;
                                })(),
                              })
                            }

                            className="h-7"
                          >
                            <PackagePlus className="w-3.5 h-3.5 mr-1" />
                            Selecionar
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7"
                            onClick={() => openNew(sub.id)}
                            title={`Nova subcategoria dentro de ${sub.name}`}
                          >
                            <Plus className="w-3.5 h-3.5 mr-1" />
                            Sub
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => openEdit(sub)}>
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDelete(sub)}
                            className="text-destructive hover:text-destructive"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      {expandedSub?.id === sub.id && (
                        <div className="ml-6 mt-1 mb-2 rounded-md border bg-background p-3">
                          {loadingProducts ? (
                            <p className="text-xs text-muted-foreground">Carregando produtos...</p>
                          ) : expandedProducts.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              Nenhum produto nesta categoria ainda.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {expandedProducts.map((p) => (
                                <div key={p.id} className="flex items-center gap-2 rounded border p-1.5">
                                  {p.image_url ? (
                                    <img
                                      src={p.image_url}
                                      alt={p.name}
                                      className="w-10 h-10 rounded object-cover bg-muted"
                                      loading="lazy"
                                    />
                                  ) : (
                                    <div className="w-10 h-10 rounded bg-muted" />
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-medium truncate">{p.name}</p>
                                    {p.price != null && (
                                      <p className="text-xs text-muted-foreground">
                                        R$ {p.price.toFixed(2).replace('.', ',')}
                                      </p>
                                    )}
                                  </div>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive hover:text-destructive h-7 w-7 p-0"
                                    title="Remover da categoria"
                                    disabled={removingId === p.id}
                                    onClick={() => removeProductFromSub(p.id)}
                                  >
                                    {removingId === p.id ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <X className="w-3.5 h-3.5" />
                                    )}
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing
                ? editing.is_primary
                  ? `Editar Primária: ${editing.name}`
                  : 'Editar Subcategoria'
                : 'Nova Subcategoria'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {!editing?.is_primary && (
              <div>
                <Label>Categoria pai *</Label>
                <Select value={parentId || undefined} onValueChange={setParentId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Escolha onde ela vai ficar" />
                  </SelectTrigger>
                  <SelectContent>
                    {primaries.flatMap((p) => [
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>,
                      ...getDescendantsOf(p.id)
                        .filter((d) => d.id !== editing?.id)
                        .map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {`${'\u00A0'.repeat(d.depth * 4)}↳ ${d.name}`}
                          </SelectItem>
                        )),
                    ])}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div>
              <Label>Nome *</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Iscas artificiais, Varas de carbono"
                maxLength={50}
                disabled={editing?.is_primary}
              />
              {editing?.is_primary && (
                <p className="text-xs text-muted-foreground mt-1">
                  O nome de categorias primárias não pode ser alterado.
                </p>
              )}
            </div>

            <div>
              <Label>Descrição</Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Breve descrição"
                maxLength={200}
                rows={2}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Ícone (Lucide)</Label>
                <Input
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="Ex: Fish, Anchor"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  lucide.dev/icons
                </p>
              </div>
              <div>
                <Label>Ordem de exibição</Label>
                <Input
                  type="number"
                  value={displayOrder}
                  onChange={(e) => setDisplayOrder(e.target.value)}
                  min="0"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? 'Salvando...' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {pickerSub && (
        <SubcategoryProductPicker
          open={!!pickerSub}
          onOpenChange={(o) => !o && setPickerSub(null)}
          subcategoryName={pickerSub.name}
          primaryName={pickerSub.primaryName}
          ancestorSubcategoryNames={pickerSub.ancestorSubNames}
        />

      )}
    </Card>
  );
}
