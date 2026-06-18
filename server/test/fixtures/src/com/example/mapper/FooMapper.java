package com.example.mapper;

import java.util.List;

public interface FooMapper {

    List<Foo> page(FooQuery query);

    int insertFoo(Foo foo);
}
