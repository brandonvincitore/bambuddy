export type Item = Record<string, unknown>;

export function item(id: number, filename: string, over: Item = {}): Item {
  return {
    id,
    folder_id: null,
    is_external: false,
    filename,
    file_type: 'gcode.3mf',
    file_size: 1048576,
    thumbnail_path: null,
    print_count: 0,
    duplicate_count: 0,
    created_by_id: 7,
    created_by_username: 'operator1',
    created_at: '2024-01-01T00:00:00Z',
    fs_modified_at: null,
    print_name: null,
    print_time_seconds: null,
    filament_used_grams: null,
    sliced_for_model: null,
    tags: [],
    variant_group_id: null,
    variant_count: 0,
    variant_group_name: null,
    variant_position: null,
    variant_elsewhere: false,
    folder_name: null,
    ...over,
  };
}
